import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import {
  compareByUrgency,
  readExtras,
  taskSchema,
  type Task,
  type TaskExtras,
} from "../shared/task.ts";

const taskList = z.array(taskSchema);
type TaskChanges = Partial<Pick<Task, "title" | "done">> & {
  due?: string | null;
  priority?: TaskExtras["priority"] | null;
  effort?: TaskExtras["effort"] | null;
};

export type { Task } from "../shared/task.ts";

export interface TaskStore {
  list(): Task[];
  create(title: string, extras?: TaskExtras): Task;
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
}

export function createJsonTaskStore(filename: string): TaskStore {
  function list(): Task[] {
    if (!existsSync(filename)) return [];
    return taskList.parse(JSON.parse(readFileSync(filename, "utf8")));
  }

  // 同一服务进程内同步完成读写；替换文件前，原清单始终完整可读。
  function save(tasks: Task[]) {
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + ".tmp";
    writeFileSync(temporary, JSON.stringify(tasks, null, 2) + "\n");
    renameSync(temporary, filename);
  }

  return {
    list,

    create(title, extras) {
      const task = { id: randomUUID(), title, done: false, ...extras };
      const tasks = list();

      // 手动拖拽过的列表里，新任务按紧迫度插入并顺延兄弟位置；自动排序的列表追加即可。
      const siblings = tasks.filter((item) => item.parentId === task.parentId);
      if (siblings.some((item) => typeof item.position === "number")) {
        const incoming = { done: false, ...readExtras(task) };
        let insertIndex = 0;
        for (const sibling of siblings) {
          if (typeof sibling.position !== "number") continue;
          if (compareByUrgency({ done: sibling.done, ...readExtras(sibling) }, incoming) < 0) {
            insertIndex += 1;
          }
        }
        for (const sibling of siblings) {
          const position = sibling.position;
          if (typeof position === "number" && position >= insertIndex) {
            sibling.position = position + 1;
          }
        }
        task.position = insertIndex;
      }

      save([...tasks, task]);
      return task;
    },

    update(id, changes) {
      const tasks = list();
      const task = tasks.find((item) => item.id === id);
      if (!task) return undefined;

      // null 表示清除该字段，而不是写入空值。
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete task[key];
        else task[key] = value;
      }
      save(tasks);
      return task;
    },

    remove(id) {
      const tasks = list();
      const removed = new Set([id]);
      // 子任务随父任务一起删除；逐层收集，支持任意嵌套深度。
      let changed = true;
      while (changed) {
        changed = false;
        for (const task of tasks) {
          if (
            typeof task.parentId === "string" &&
            removed.has(task.parentId) &&
            !removed.has(task.id)
          ) {
            removed.add(task.id);
            changed = true;
          }
        }
      }

      const remaining = tasks.filter((task) => !removed.has(task.id));
      if (remaining.length === tasks.length) return false;

      save(remaining);
      return true;
    },
  };
}
