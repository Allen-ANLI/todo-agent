import { z } from "zod";

export const titleSchema = z
  .string()
  .trim()
  .min(1, "任务标题至少 1 个字符")
  .max(200, "任务标题最多 200 个字符");

export const dueDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "到期日格式应为 YYYY-MM-DD")
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }, "到期日不是有效的日期");

export const dueTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "时间格式应为 HH:mm");

export const prioritySchema = z.enum(["high", "medium", "low"], {
  error: "优先级应为 high、medium 或 low",
});
export const effortSchema = z
  .number()
  .min(0.5, "工作量至少 0.5 小时")
  .max(12, "工作量最多 12 小时")
  .multipleOf(0.5, "工作量以 0.5 小时为步进");

export const taskExtrasSchema = z.object({
  due: dueDateSchema.optional(),
  dueTime: dueTimeSchema.optional(),
  priority: prioritySchema.optional(),
  effort: effortSchema.optional(),
  parentId: z.string().min(1).optional(),
  position: z.number().int().min(0).optional(),
});
export type TaskExtras = z.infer<typeof taskExtrasSchema>;

// 只校验核心字段，文件里已有的其他字段原样保留，兼容旧清单。
export const taskSchema = z.looseObject({ id: z.string(), title: z.string(), done: z.boolean() });
export type Task = z.infer<typeof taskSchema>;

// 逐字段宽容解析：旧数据里某个扩展字段失效时只丢弃该字段，不牵连其他字段。
export function readExtras(task: Task): TaskExtras {
  const extras: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(taskExtrasSchema.shape)) {
    const parsed = schema.safeParse(task[key]);
    if (parsed.success && parsed.data !== undefined) extras[key] = parsed.data;
  }
  return extras as TaskExtras;
}

const priorityWeight = { high: 0, medium: 1, low: 2 };

export type UrgencyFields = Pick<TaskExtras, "due" | "dueTime" | "priority"> & { done: boolean };

// 统一排序规则：未完成在前，到期越近越靠前（无到期日最后），同时到期优先级高在前。
export function compareByUrgency(a: UrgencyFields, b: UrgencyFields) {
  if (a.done !== b.done) return Number(a.done) - Number(b.done);
  const dueA = (a.due ?? "9999-12-31") + (a.dueTime ?? "99:99");
  const dueB = (b.due ?? "9999-12-31") + (b.dueTime ?? "99:99");
  if (dueA !== dueB) return dueA < dueB ? -1 : 1;
  return (
    (a.priority ? priorityWeight[a.priority] : 3) - (b.priority ? priorityWeight[b.priority] : 3)
  );
}
