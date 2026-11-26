import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { createAgent, maxToolRounds, type Complete } from "./agent.ts";
import { createJsonTaskStore, type TaskStore } from "./task-store.ts";

async function tempStore(t: TestContext): Promise<TaskStore> {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return createJsonTaskStore(join(directory, "tasks.json"));
}

function toolCall(name: string, args: unknown): ChatCompletionMessageToolCall {
  return {
    id: `call_${name}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function assistant(
  content: string | null,
  toolCalls?: ChatCompletionMessageToolCall[],
): ChatCompletionMessage {
  return { role: "assistant", content, refusal: null, tool_calls: toolCalls };
}

function user(content: string) {
  return { role: "user" as const, content };
}

function fakeModel() {
  const queue: ChatCompletionMessage[] = [];
  const calls: ChatCompletionMessageParam[][] = [];
  const toolsets: ChatCompletionTool[][] = [];
  const complete: Complete = async (messages, tools) => {
    calls.push([...messages]);
    toolsets.push(tools);
    const next = queue.shift();
    if (!next) throw new Error("没有预设的模型回复");
    return next;
  };
  return { queue, calls, toolsets, complete };
}

function lastToolResult(calls: ChatCompletionMessageParam[][]) {
  const last = calls.at(-1)?.at(-1);
  assert.equal(last?.role, "tool");
  return JSON.parse(String(last?.content));
}

const now = () => new Date(2026, 10, 26, 12, 0, 0);

test("创建任务：执行 create_task 写入存储并返回模型回复", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "买牛奶" })]),
    assistant("好的，已记下「买牛奶」。"),
  );
  const agent = createAgent(tasks, model.complete, { now });

  const reply = await agent.reply([
    user("你好"),
    { role: "assistant", content: "你好！" },
    user("帮我记一下买牛奶"),
  ]);
  assert.equal(reply, "好的，已记下「买牛奶」。");
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [{ title: "买牛奶", done: false }],
  );

  const first = model.calls[0];
  assert.equal(first[0].role, "system");
  assert.match(String(first[0].content), /2026-11-26/);
  assert.deepEqual(first[2], { role: "assistant", content: "你好！" });
  assert.deepEqual(first.at(-1), { role: "user", content: "帮我记一下买牛奶" });
  assert.equal(model.toolsets[0].length, 4);
});

test("验收对话：创建、查看、完成、删除全流程", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });

  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "买牛奶" })]),
    assistant("已记下「买牛奶」。"),
  );
  await agent.reply([user("帮我记一下买牛奶")]);
  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "取快递" })]),
    assistant("已记下「取快递」。"),
  );
  await agent.reply([user("再记一条取快递")]);

  const [milk, pickup] = tasks.list();
  model.queue.push(
    assistant(null, [toolCall("list_tasks", {})]),
    assistant("1. 买牛奶 — 待办\n2. 取快递 — 待办"),
  );
  await agent.reply([user("我有哪些任务？")]);
  assert.deepEqual(
    lastToolResult(model.calls).tasks.map((task: { title: string }) => task.title),
    ["买牛奶", "取快递"],
  );

  model.queue.push(
    assistant(null, [toolCall("list_tasks", {})]),
    assistant(null, [toolCall("update_task", { id: milk.id, done: true })]),
    assistant("「买牛奶」已完成，「取快递」仍待办。"),
  );
  await agent.reply([user("牛奶买好了")]);
  assert.equal(tasks.list().find((task) => task.id === milk.id)?.done, true);
  assert.equal(tasks.list().find((task) => task.id === pickup.id)?.done, false);

  model.queue.push(
    assistant(null, [toolCall("delete_task", { id: pickup.id })]),
    assistant("已删除「取快递」。"),
  );
  await agent.reply([user("取快递这条删掉吧")]);

  model.queue.push(assistant(null, [toolCall("list_tasks", {})]), assistant("1. 买牛奶 — 已完成"));
  const reply = await agent.reply([user("再给我看看清单")]);
  assert.equal(reply, "1. 买牛奶 — 已完成");
  assert.deepEqual(
    tasks.list().map((task) => [task.title, task.done]),
    [["买牛奶", true]],
  );
});

test("到期筛选：today 和 overdue 按服务端日期计算", async (t) => {
  const tasks = await tempStore(t);
  tasks.create("今天交报告", { due: "2026-11-26" });
  tasks.create("逾期任务", { due: "2026-11-20" });
  const doneOverdue = tasks.create("已完成的逾期任务", { due: "2026-11-20" });
  tasks.update(doneOverdue.id, { done: true });
  tasks.create("未来任务", { due: "2026-12-01" });
  tasks.create("无到期日");

  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("list_tasks", { filter: "today" })]),
    assistant("今天到期：交报告。"),
  );
  await agent.reply([user("今天有哪些任务到期？")]);
  const todayResult = lastToolResult(model.calls);
  assert.equal(todayResult.today, "2026-11-26");
  assert.deepEqual(
    todayResult.tasks.map((task: { title: string }) => task.title),
    ["今天交报告"],
  );

  model.queue.push(
    assistant(null, [toolCall("list_tasks", { filter: "overdue" })]),
    assistant("有一条逾期任务。"),
  );
  await agent.reply([user("有哪些逾期了？")]);
  assert.deepEqual(
    lastToolResult(model.calls).tasks.map((task: { title: string }) => task.title),
    ["逾期任务"],
  );
});

test("非法参数不会写入存储，错误回传给模型纠正", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });

  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "   " })]),
    assistant("标题不能为空，请告诉我要记什么。"),
  );
  const reply = await agent.reply([user("帮我记一下")]);
  assert.equal(reply, "标题不能为空，请告诉我要记什么。");
  assert.equal(tasks.list().length, 0);
  assert.match(lastToolResult(model.calls).error, /标题/);

  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "交报告", due: "2026-02-30" })]),
    assistant("这个日期不存在。"),
  );
  await agent.reply([user("记一下交报告，2 月 30 号到期")]);
  assert.equal(tasks.list().length, 0);
  assert.match(lastToolResult(model.calls).error, /有效/);
});

test("未知工具和坏 JSON 参数都返回错误而不中断", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  const broken: ChatCompletionMessageToolCall = {
    id: "call_broken",
    type: "function",
    function: { name: "create_task", arguments: "不是 JSON" },
  };
  model.queue.push(
    assistant(null, [toolCall("drop_table", {})]),
    assistant(null, [broken]),
    assistant("抱歉，刚才的操作没有成功。"),
  );

  const reply = await agent.reply([user("你好")]);
  assert.equal(reply, "抱歉，刚才的操作没有成功。");
  assert.equal(tasks.list().length, 0);
  assert.equal(model.calls.length, 3);
});

test("工具轮数达到上限时给出兜底回复", async (t) => {
  const tasks = await tempStore(t);
  let count = 0;
  const complete: Complete = async () => {
    count += 1;
    return assistant(null, [toolCall("list_tasks", {})]);
  };
  const agent = createAgent(tasks, complete, { now });
  const reply = await agent.reply([user("你好")]);
  assert.equal(count, maxToolRounds);
  assert.match(reply, /没有全部完成/);
});

test("模型调用失败时返回友好提示而不是抛错", async (t) => {
  const tasks = await tempStore(t);
  const complete: Complete = async () => {
    throw new Error("429 Too Many Requests");
  };
  const agent = createAgent(tasks, complete, { now });
  assert.match(await agent.reply([user("你好")]), /稍后重试/);
});

test("未配置密钥时提示配置方法", async (t) => {
  const tasks = await tempStore(t);
  const previous = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  t.after(() => {
    if (previous !== undefined) process.env.DEEPSEEK_API_KEY = previous;
  });
  const agent = createAgent(tasks);
  assert.match(await agent.reply([user("你好")]), /DEEPSEEK_API_KEY/);
});

test("删除父任务时连同子任务一起删除", async (t) => {
  const tasks = await tempStore(t);
  const parent = tasks.create("准备周报");
  const child = tasks.create("收集数据", { parentId: parent.id });
  tasks.create("核对数字", { parentId: child.id });
  tasks.create("无关任务");

  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("delete_task", { id: parent.id })]),
    assistant("已删除「准备周报」及其子任务。"),
  );
  await agent.reply([user("把准备周报删了")]);
  assert.deepEqual(
    tasks.list().map((task) => task.title),
    ["无关任务"],
  );
});

test("创建子任务时校验上级任务存在", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "子任务", parentId: "missing" })]),
    assistant("找不到上级任务。"),
  );
  await agent.reply([user("给不存在的任务加个子任务")]);
  assert.equal(tasks.list().length, 0);
  assert.match(lastToolResult(model.calls).error, /上级/);
});

test("update_task 用 null 清除到期日和优先级", async (t) => {
  const tasks = await tempStore(t);
  const task = tasks.create("买牛奶", { due: "2026-11-27", priority: "high" });
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("update_task", { id: task.id, due: null, priority: null })]),
    assistant("已清除到期日和优先级。"),
  );
  await agent.reply([user("把买牛奶的到期日去掉")]);
  const stored = tasks.list()[0];
  assert.equal("due" in stored, false);
  assert.equal("priority" in stored, false);
  assert.equal(stored.title, "买牛奶");
});

test("update_task 至少要提供一个修改字段", async (t) => {
  const tasks = await tempStore(t);
  const task = tasks.create("买牛奶");
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("update_task", { id: task.id })]),
    assistant("请说明要修改什么。"),
  );
  await agent.reply([user("改一下买牛奶")]);
  assert.match(lastToolResult(model.calls).error, /至少/);
  assert.equal(tasks.list()[0].done, false);
});

test("模型没有输出文本时给出兜底回复，空清单返回空数组", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(assistant(null));
  assert.match(await agent.reply([user("你好")]), /没有理解/);

  model.queue.push(assistant(null, [toolCall("list_tasks", {})]), assistant("清单是空的。"));
  await agent.reply([user("我有哪些任务？")]);
  assert.deepEqual(lastToolResult(model.calls).tasks, []);
});

test("创建任务可携带具体时间和小时工作量", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [
      toolCall("create_task", {
        title: "交报告",
        due: "2026-11-27",
        dueTime: "15:00",
        effort: 2.5,
      }),
    ]),
    assistant("已记下，明天 15:00 到期，预计 2.5 小时。"),
  );
  await agent.reply([user("记一下交报告，明天下午三点截止，大概两个半小时")]);
  const task = tasks.list()[0];
  assert.equal(task.due, "2026-11-27");
  assert.equal(task.dueTime, "15:00");
  assert.equal(task.effort, 2.5);
});

test("逾期筛选计入当天的具体时间", async (t) => {
  const tasks = await tempStore(t);
  tasks.create("上午开会", { due: "2026-11-26", dueTime: "09:00" });
  tasks.create("下午开会", { due: "2026-11-26", dueTime: "15:00" });
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("list_tasks", { filter: "overdue" })]),
    assistant("上午开会已经逾期。"),
  );
  await agent.reply([user("有哪些逾期了？")]);
  assert.deepEqual(
    lastToolResult(model.calls).tasks.map((task: { title: string }) => task.title),
    ["上午开会"],
  );
});

test("list_tasks 按紧迫度排序返回", async (t) => {
  const tasks = await tempStore(t);
  tasks.create("远", { due: "2027-01-01" });
  tasks.create("近", { due: "2026-12-01" });
  tasks.create("无日期");
  const finished = tasks.create("已完成", { due: "2026-11-01" });
  tasks.update(finished.id, { done: true });

  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(assistant(null, [toolCall("list_tasks", {})]), assistant("清单如下。"));
  await agent.reply([user("我有哪些任务？")]);
  assert.deepEqual(
    lastToolResult(model.calls).tasks.map((task: { title: string }) => task.title),
    ["近", "远", "无日期", "已完成"],
  );
});

test("子任务下不能再创建子任务", async (t) => {
  const tasks = await tempStore(t);
  const parent = tasks.create("准备周报");
  const child = tasks.create("收集数据", { parentId: parent.id });
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "核对数字", parentId: child.id })]),
    assistant("子任务下不能再加子任务了。"),
  );
  await agent.reply([user("给收集数据加个子任务")]);
  assert.equal(tasks.list().length, 2);
  assert.match(lastToolResult(model.calls).error, /两级/);
});

test("没有到期日时拒绝设置具体时间", async (t) => {
  const tasks = await tempStore(t);
  const model = fakeModel();
  const agent = createAgent(tasks, model.complete, { now });
  model.queue.push(
    assistant(null, [toolCall("create_task", { title: "交报告", dueTime: "15:00" })]),
    assistant("请先告诉我哪一天到期。"),
  );
  await agent.reply([user("记一下交报告，下午三点截止")]);
  assert.equal(tasks.list().length, 0);
  assert.match(lastToolResult(model.calls).error, /到期日/);
});
