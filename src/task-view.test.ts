import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../shared/task.ts";
import { buildTree } from "./task-view.ts";

function task(id: string, extras: Record<string, unknown> = {}): Task {
  return { id, title: id, done: false, ...extras };
}

test("默认按到期日排序：越近越靠前，无到期日排最后", () => {
  const roots = buildTree([
    task("远", { due: "2027-01-10" }),
    task("近", { due: "2026-12-01" }),
    task("无日期"),
  ]);
  assert.deepEqual(
    roots.map((root) => root.id),
    ["近", "远", "无日期"],
  );
});

test("同一天到期：时间早在前，其次优先级高在前", () => {
  const roots = buildTree([
    task("低", { due: "2026-12-01", priority: "low" }),
    task("高", { due: "2026-12-01", priority: "high" }),
    task("未设", { due: "2026-12-01" }),
    task("上午", { due: "2026-12-01", dueTime: "09:00", priority: "low" }),
  ]);
  assert.deepEqual(
    roots.map((root) => root.id),
    ["上午", "高", "低", "未设"],
  );
});

test("已完成任务沉底，即使到期日更早", () => {
  const roots = buildTree([
    task("已完成", { done: true, due: "2026-11-01" }),
    task("待办", { due: "2027-01-01" }),
  ]);
  assert.deepEqual(
    roots.map((root) => root.id),
    ["待办", "已完成"],
  );
});

test("拖拽过的列表固定为手动顺序，未定位任务排末尾", () => {
  const roots = buildTree([
    task("甲", { due: "2027-01-01", position: 1 }),
    task("乙", { due: "2026-12-01", position: 0 }),
    task("新来的", { due: "2026-11-27" }),
  ]);
  assert.deepEqual(
    roots.map((root) => root.id),
    ["乙", "甲", "新来的"],
  );
});

test("子任务独立排序，不影响主列表", () => {
  const roots = buildTree([
    task("父"),
    task("子远", { parentId: "父", due: "2027-01-01" }),
    task("子近", { parentId: "父", due: "2026-12-01" }),
  ]);
  assert.deepEqual(
    roots[0].children.map((child) => child.id),
    ["子近", "子远"],
  );
});
