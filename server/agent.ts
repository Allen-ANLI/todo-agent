import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { z } from "zod";
import type { ChatMessage } from "../shared/chat.ts";
import {
  compareByUrgency,
  dueDateSchema,
  dueTimeSchema,
  effortSchema,
  prioritySchema,
  readExtras,
  taskExtrasSchema,
  titleSchema,
} from "../shared/task.ts";
import { getModelClient, model } from "./model.ts";
import type { Task, TaskStore } from "./task-store.ts";

export type { ChatMessage } from "../shared/chat.ts";

export type Complete = (
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
) => Promise<ChatCompletionMessage>;

export const maxToolRounds = 8;

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function formatDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function systemPrompt(today: Date) {
  return `你是小明，一个用中文帮用户管理待办清单的智能体。今天是 ${formatDate(today)}（${weekdays[today.getDay()]}）。

任务操作一律通过工具完成，不要编造任务或 id：
- 用户提到某条任务时，先用 list_tasks 按标题找到 id，再修改或删除；找不到或有多条相似任务时，先向用户确认，不要猜。
- 「今天」「明天」「下周一」等相对日期按今天换算成 YYYY-MM-DD。
- 优先级 high/medium/low 对应用户说的高/中/低；工作量按小时估（0.5 至 12，半小时步进），「大概两小时」→ effort: 2。
- 截止时间可选到分钟：dueTime（HH:mm）须与 due 搭配，「明天下午三点」→ due 为明天、dueTime 为 15:00。
- 子任务下不能再创建子任务（最多两级）；删除父任务会连同其子任务一起删除，执行前向用户说明。
- 工具返回 error 时，用友好的中文说明原因，必要时澄清后重试。

回复用简短自然的中文纯文本，不要用 Markdown 语法。list_tasks 返回的清单已按紧迫度排好序，列清单时按该顺序用编号列表，不要自行重排；标注每条的完成状态，有到期日的注明日期和时间，逾期或今天到期的要提醒；子任务缩进列在父任务下。清单为空时直接说明。`;
}

const tools: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "list_tasks",
      description:
        "查看任务清单，返回 today（今天日期）和 tasks 数组（已按紧迫度排序：未完成在前、到期近在前、优先级高在前），每条含 id、title、done 及可选的 due、dueTime、priority、effort（小时）、parentId。",
      parameters: {
        type: "object",
        properties: {
          filter: {
            type: "string",
            enum: ["all", "pending", "done", "today", "overdue"],
            description:
              "all 全部（默认）；pending 未完成；done 已完成；today 今天到期；overdue 已逾期未完成",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_task",
      description: "新建一条待办任务。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "任务标题，1 至 200 个字符" },
          due: { type: "string", description: "到期日，YYYY-MM-DD" },
          dueTime: { type: "string", description: "可选具体时间 HH:mm，须同时提供 due" },
          priority: {
            type: "string",
            enum: ["high", "medium", "low"],
            description: "优先级：高/中/低",
          },
          effort: {
            type: "number",
            minimum: 0.5,
            maximum: 12,
            description: "预计工作量（小时），0.5 至 12",
          },
          parentId: {
            type: "string",
            description: "上级任务 id，创建子任务时提供；上级任务本身不能是子任务（最多两级）",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_task",
      description:
        "修改任务的标题、完成状态、到期日、具体时间、优先级或工作量；due/dueTime/priority/effort 传 null 表示清除。",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "要修改的任务 id" },
          title: { type: "string", description: "新标题，1 至 200 个字符" },
          done: { type: "boolean", description: "true 标记完成，false 恢复待办" },
          due: { type: ["string", "null"], description: "到期日 YYYY-MM-DD，null 清除" },
          dueTime: {
            type: ["string", "null"],
            description: "具体时间 HH:mm，null 清除；须有到期日",
          },
          priority: {
            type: ["string", "null"],
            enum: ["high", "medium", "low", null],
            description: "优先级，null 清除",
          },
          effort: {
            type: ["number", "null"],
            minimum: 0.5,
            maximum: 12,
            description: "工作量（小时），null 清除",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_task",
      description: "删除一条任务；如果是父任务，其子任务会一并删除。",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "要删除的任务 id" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

const listInput = z.strictObject({
  filter: z.enum(["all", "pending", "done", "today", "overdue"]).optional(),
});
const createInput = z
  .strictObject({ title: titleSchema, ...taskExtrasSchema.shape })
  .omit({ position: true })
  .refine((input) => !input.dueTime || input.due, "设置具体时间前请先设置到期日");
const updateInput = z
  .strictObject({
    id: z.string().min(1),
    title: titleSchema.optional(),
    done: z.boolean().optional(),
    due: dueDateSchema.nullable().optional(),
    dueTime: dueTimeSchema.nullable().optional(),
    priority: prioritySchema.nullable().optional(),
    effort: effortSchema.nullable().optional(),
  })
  .refine((changes) => Object.keys(changes).length > 1, "请至少提供一个要修改的字段");
const deleteInput = z.strictObject({ id: z.string().min(1) });

function matchesFilter(task: Task, filter: string, today: string, minutes: number) {
  const due = typeof task.due === "string" ? task.due : undefined;
  const dueTime = typeof task.dueTime === "string" ? task.dueTime : undefined;
  switch (filter) {
    case "pending":
      return !task.done;
    case "done":
      return task.done;
    case "today":
      return due === today;
    case "overdue": {
      if (task.done || due === undefined) return false;
      if (due < today) return true;
      if (due > today || !dueTime) return false;
      const [hour, minute] = dueTime.split(":").map(Number);
      return hour * 60 + minute < minutes;
    }
    default:
      return true;
  }
}

function executeTool(tasks: TaskStore, name: string, input: unknown, now: Date): unknown {
  const today = formatDate(now);
  switch (name) {
    case "list_tasks": {
      const parsed = listInput.safeParse(input);
      if (!parsed.success) return { error: parsed.error.issues[0].message };
      const filter = parsed.data.filter ?? "all";
      const minutes = now.getHours() * 60 + now.getMinutes();
      const selected = tasks.list().filter((task) => matchesFilter(task, filter, today, minutes));
      selected.sort((a, b) =>
        compareByUrgency({ done: a.done, ...readExtras(a) }, { done: b.done, ...readExtras(b) }),
      );
      return { today, tasks: selected };
    }
    case "create_task": {
      const parsed = createInput.safeParse(input);
      if (!parsed.success) return { error: parsed.error.issues[0].message };
      const { title, ...extras } = parsed.data;
      if (extras.parentId) {
        const parent = tasks.list().find((task) => task.id === extras.parentId);
        if (!parent) return { error: "找不到上级任务，请先确认父任务存在。" };
        if (parent.parentId) return { error: "子任务下不能再创建子任务，最多两级。" };
      }
      return { task: tasks.create(title, extras) };
    }
    case "update_task": {
      const parsed = updateInput.safeParse(input);
      if (!parsed.success) return { error: parsed.error.issues[0].message };
      const { id, ...changes } = parsed.data;
      const existing = tasks.list().find((task) => task.id === id);
      if (!existing) return { error: "找不到这条任务。" };
      const due =
        changes.due !== undefined
          ? changes.due
          : typeof existing.due === "string"
            ? existing.due
            : undefined;
      if (changes.dueTime && !due) return { error: "设置具体时间前请先设置到期日。" };
      if (changes.due === null && changes.dueTime === undefined) changes.dueTime = null;
      return { task: tasks.update(id, changes) };
    }
    case "delete_task": {
      const parsed = deleteInput.safeParse(input);
      if (!parsed.success) return { error: parsed.error.issues[0].message };
      return tasks.remove(parsed.data.id) ? { deleted: true } : { error: "找不到这条任务。" };
    }
    default:
      return { error: `没有名为 ${name} 的工具。` };
  }
}

function runTool(tasks: TaskStore, call: ChatCompletionMessageToolCall, now: Date): string {
  if (call.type !== "function") return JSON.stringify({ error: "不支持的工具类型。" });
  let input: unknown;
  try {
    input = JSON.parse(call.function.arguments);
  } catch {
    return JSON.stringify({ error: "工具参数不是有效的 JSON。" });
  }
  return JSON.stringify(executeTool(tasks, call.function.name, input, now));
}

async function requestDeepSeek(
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
): Promise<ChatCompletionMessage> {
  const completion = await getModelClient().chat.completions.create(
    { model, messages, tools },
    { timeout: 60_000, maxRetries: 1 },
  );
  const message = completion.choices[0]?.message;
  if (!message) throw new Error("模型没有返回任何结果");
  return message;
}

export function createAgent(
  tasks: TaskStore,
  complete: Complete = requestDeepSeek,
  options?: { now?: () => Date },
) {
  const now = options?.now ?? (() => new Date());

  async function reply(messages: ChatMessage[]): Promise<string> {
    if (complete === requestDeepSeek && !process.env.DEEPSEEK_API_KEY) {
      return "还没有配置模型密钥：请在 .env 中填写 DEEPSEEK_API_KEY 后重启服务。";
    }

    const today = now();
    const conversation: ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt(today) },
      ...messages.map((message): ChatCompletionMessageParam =>
        message.role === "user"
          ? { role: "user", content: message.content }
          : { role: "assistant", content: message.content },
      ),
    ];

    try {
      for (let round = 0; round < maxToolRounds; round++) {
        const answer = await complete(conversation, tools);
        if (!answer.tool_calls?.length) {
          return answer.content?.trim() || "抱歉，我没有理解，请换个说法再试一次。";
        }
        conversation.push(answer);
        for (const call of answer.tool_calls) {
          conversation.push({
            role: "tool",
            tool_call_id: call.id,
            content: runTool(tasks, call, today),
          });
        }
      }
      return "这次要做的操作有点多，我没有全部完成，请把剩下的再说一遍。";
    } catch (error) {
      console.error(error);
      return "模型服务暂时不可用，请稍后重试。";
    }
  }

  return { reply };
}
