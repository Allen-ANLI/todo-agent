import { Router } from "express";
import { z } from "zod";
import {
  dueDateSchema,
  dueTimeSchema,
  effortSchema,
  prioritySchema,
  taskExtrasSchema,
  titleSchema,
} from "../shared/task.ts";
import type { TaskStore } from "./task-store.ts";

const createTaskSchema = z
  .strictObject({ title: titleSchema, ...taskExtrasSchema.shape })
  .omit({ position: true })
  .refine((input) => !input.dueTime || input.due, "设置具体时间前请先设置到期日");
const updateTaskSchema = z
  .strictObject({
    title: titleSchema.optional(),
    done: z.boolean().optional(),
    due: dueDateSchema.nullable().optional(),
    dueTime: dueTimeSchema.nullable().optional(),
    priority: prioritySchema.nullable().optional(),
    effort: effortSchema.nullable().optional(),
    position: z.number().int().min(0).optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0);

const taskNotFound = { error: "找不到这条任务。" };

export function taskRouter(tasks: TaskStore) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(tasks.list());
  });

  router.post("/", (req, res) => {
    const input = createTaskSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: input.error.issues[0].message });
    }

    const { title, ...extras } = input.data;
    if (extras.parentId) {
      const parent = tasks.list().find((task) => task.id === extras.parentId);
      if (!parent) return res.status(400).json({ error: "找不到上级任务。" });
      if (parent.parentId) {
        return res.status(400).json({ error: "子任务下不能再创建子任务。" });
      }
    }
    res.status(201).json(tasks.create(title, extras));
  });

  router.patch("/:id", (req, res) => {
    const input = updateTaskSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: "请提供有效的 title、done、due、dueTime、priority、effort 或 position 字段。",
      });
    }

    const existing = tasks.list().find((task) => task.id === req.params.id);
    if (!existing) return res.status(404).json(taskNotFound);

    const changes = { ...input.data };
    const due =
      changes.due !== undefined
        ? changes.due
        : typeof existing.due === "string"
          ? existing.due
          : undefined;
    if (changes.dueTime && !due) {
      return res.status(400).json({ error: "设置具体时间前请先设置到期日。" });
    }
    // 到期日清除后，具体时间不再有意义，一并清除。
    if (changes.due === null && changes.dueTime === undefined) changes.dueTime = null;

    res.json(tasks.update(req.params.id, changes));
  });

  router.delete("/:id", (req, res) => {
    if (!tasks.remove(req.params.id)) return res.status(404).json(taskNotFound);
    res.sendStatus(204);
  });

  return router;
}
