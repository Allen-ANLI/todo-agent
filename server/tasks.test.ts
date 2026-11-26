import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp } from "./app.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function startTestApp(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = createApp({
    tasks: createJsonTaskStore(join(directory, "tasks.json")),
    reply: async () => "收到",
  });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function request(method: string, path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
    };
  }

  return { request };
}

test("创建任务可携带到期日、优先级、工作量和上级任务", async (t) => {
  const { request } = await startTestApp(t);
  const parent = await request("POST", "/api/tasks", { title: "准备周报" });
  assert.equal(parent.status, 201);

  const child = await request("POST", "/api/tasks", {
    title: "收集数据",
    due: "2026-11-27",
    dueTime: "15:00",
    priority: "high",
    effort: 2,
    parentId: parent.body.id,
  });
  assert.equal(child.status, 201);
  assert.deepEqual(child.body, {
    id: child.body.id,
    title: "收集数据",
    done: false,
    due: "2026-11-27",
    dueTime: "15:00",
    priority: "high",
    effort: 2,
    parentId: parent.body.id,
  });
});

test("拒绝无效的扩展字段", async (t) => {
  const { request } = await startTestApp(t);
  assert.equal(
    (await request("POST", "/api/tasks", { title: "x", due: "2026-02-30" })).status,
    400,
  );
  assert.equal((await request("POST", "/api/tasks", { title: "x", due: "明天" })).status, 400);
  assert.equal(
    (await request("POST", "/api/tasks", { title: "x", priority: "urgent" })).status,
    400,
  );
  assert.equal((await request("POST", "/api/tasks", { title: "x", effort: "small" })).status, 400);
  assert.equal((await request("POST", "/api/tasks", { title: "x", effort: 0.3 })).status, 400);
  assert.equal((await request("POST", "/api/tasks", { title: "x", effort: 13 })).status, 400);
  assert.equal((await request("POST", "/api/tasks", { title: "x", dueTime: "15:00" })).status, 400);
  assert.equal(
    (await request("POST", "/api/tasks", { title: "x", due: "2026-11-27", dueTime: "25:00" }))
      .status,
    400,
  );
  assert.equal(
    (await request("POST", "/api/tasks", { title: "x", parentId: "missing" })).status,
    400,
  );
  assert.equal((await request("POST", "/api/tasks", { title: "x", unknown: 1 })).status, 400);
});

test("具体截止时间可选，清除到期日时一并清除", async (t) => {
  const { request } = await startTestApp(t);
  const created = await request("POST", "/api/tasks", { title: "交报告", due: "2026-11-27" });
  const item = "/api/tasks/" + created.body.id;

  assert.equal((await request("PATCH", item, { dueTime: "09:30" })).status, 200);
  const withTime = await request("PATCH", item, { dueTime: "10:00" });
  assert.equal(withTime.body.dueTime, "10:00");
  assert.equal((await request("PATCH", item, { dueTime: null })).status, 200);

  await request("PATCH", item, { dueTime: "09:30" });
  const cleared = await request("PATCH", item, { due: null });
  assert.equal("due" in cleared.body, false);
  assert.equal("dueTime" in cleared.body, false);

  assert.equal((await request("PATCH", item, { dueTime: "09:30" })).status, 400);
});

test("PATCH position 维护子任务排序", async (t) => {
  const { request } = await startTestApp(t);
  const parent = await request("POST", "/api/tasks", { title: "准备周报" });
  const first = await request("POST", "/api/tasks", {
    title: "收集数据",
    parentId: parent.body.id,
  });
  const second = await request("POST", "/api/tasks", {
    title: "核对数字",
    parentId: parent.body.id,
  });

  assert.equal(
    (await request("PATCH", "/api/tasks/" + second.body.id, { position: 0 })).status,
    200,
  );
  assert.equal(
    (await request("PATCH", "/api/tasks/" + first.body.id, { position: 1 })).status,
    200,
  );
  assert.equal(
    (await request("PATCH", "/api/tasks/" + first.body.id, { position: -1 })).status,
    400,
  );
  const list = await request("GET", "/api/tasks");
  const positions = new Map(
    list.body.map((task: { title: string; position?: number }) => [task.title, task.position]),
  );
  assert.equal(positions.get("核对数字"), 0);
  assert.equal(positions.get("收集数据"), 1);
});

test("PATCH 修改扩展字段，null 表示清除", async (t) => {
  const { request } = await startTestApp(t);
  const created = await request("POST", "/api/tasks", {
    title: "买牛奶",
    due: "2026-11-27",
    priority: "high",
  });
  const item = "/api/tasks/" + created.body.id;

  const updated = await request("PATCH", item, { due: null, priority: "low" });
  assert.equal(updated.status, 200);
  assert.equal("due" in updated.body, false);
  assert.equal(updated.body.priority, "low");

  assert.equal((await request("PATCH", item, { parentId: "x" })).status, 400);
  assert.equal((await request("PATCH", item, {})).status, 400);
  assert.equal((await request("PATCH", item, { due: "2026-13-01" })).status, 400);
});

test("子任务下不能再创建子任务", async (t) => {
  const { request } = await startTestApp(t);
  const parent = await request("POST", "/api/tasks", { title: "准备周报" });
  const child = await request("POST", "/api/tasks", {
    title: "收集数据",
    parentId: parent.body.id,
  });
  const grand = await request("POST", "/api/tasks", {
    title: "核对数字",
    parentId: child.body.id,
  });
  assert.equal(grand.status, 400);
  assert.match(grand.body.error, /不能再创建子任务/);
});

test("手动排序的列表里新任务按紧迫度插入", async (t) => {
  const { request } = await startTestApp(t);
  const parent = await request("POST", "/api/tasks", { title: "准备周报" });
  const first = await request("POST", "/api/tasks", {
    title: "收集数据",
    parentId: parent.body.id,
  });
  const second = await request("POST", "/api/tasks", {
    title: "核对数字",
    parentId: parent.body.id,
  });
  await request("PATCH", "/api/tasks/" + first.body.id, { position: 0 });
  await request("PATCH", "/api/tasks/" + second.body.id, { position: 1 });

  const urgent = await request("POST", "/api/tasks", {
    title: "紧急插图",
    parentId: parent.body.id,
    due: "2026-11-27",
    priority: "high",
  });
  assert.equal(urgent.status, 201);
  assert.equal(urgent.body.position, 0);

  const list = await request("GET", "/api/tasks");
  const positions = new Map(
    list.body.map((task: { title: string; position?: number }) => [task.title, task.position]),
  );
  assert.equal(positions.get("收集数据"), 1);
  assert.equal(positions.get("核对数字"), 2);

  const plain = await request("POST", "/api/tasks", { title: "无排序主任务" });
  assert.equal("position" in plain.body, false);
});

test("删除父任务时子任务一并删除", async (t) => {
  const { request } = await startTestApp(t);
  const parent = await request("POST", "/api/tasks", { title: "准备周报" });
  await request("POST", "/api/tasks", {
    title: "收集数据",
    parentId: parent.body.id,
  });
  await request("POST", "/api/tasks", { title: "核对数字", parentId: parent.body.id });
  await request("POST", "/api/tasks", { title: "无关任务" });

  assert.equal((await request("DELETE", "/api/tasks/" + parent.body.id)).status, 204);
  const list = await request("GET", "/api/tasks");
  assert.deepEqual(
    list.body.map((task: { title: string }) => task.title),
    ["无关任务"],
  );
});
