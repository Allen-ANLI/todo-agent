import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { taskSchema, type Task } from "../shared/task.ts";
import { CalendarBoard } from "./CalendarBoard.tsx";
import {
  buildTree,
  dueBadge,
  flatten,
  priorityColors,
  priorityNames,
  type TaskView,
} from "./task-view.ts";

interface TaskPanelProps {
  version: number;
  open: boolean;
}

interface PanelState {
  busy: boolean;
  confirmDelete: string | null;
  addingUnder: string | null;
  subDraft: string;
  expanded: Set<string>;
  dragId: string | null;
  overId: string | null;
  highlightId: string | null;
}

interface PanelActions {
  toggle(task: TaskView): void;
  setDue(task: TaskView, due: string): void;
  setDueTime(task: TaskView, value: string): void;
  setPriority(task: TaskView, value: string): void;
  setEffort(task: TaskView, hours: number | null): void;
  remove(task: TaskView): void;
  startSub(task: TaskView): void;
  changeSubDraft(value: string): void;
  submitSub(task: TaskView): void;
  cancelSub(): void;
  toggleExpand(id: string): void;
  dragStart(task: TaskView): void;
  dragOver(task: TaskView): void;
  drop(task: TaskView): void;
  dragEnd(): void;
}

const priorityLevels = ["high", "medium", "low"] as const;

function TaskItem({
  task,
  state,
  actions,
}: {
  task: TaskView;
  state: PanelState;
  actions: PanelActions;
}) {
  const [effortDraft, setEffortDraft] = useState<number | null>(null);
  const badge =
    !task.parentId && task.due && !task.done ? dueBadge(task.due, task.dueTime) : undefined;
  const armed = state.confirmDelete === task.id;
  const expanded = state.expanded.has(task.id);
  const effortValue = effortDraft ?? task.effort ?? 0;

  function commitEffort() {
    if (effortDraft === null) return;
    actions.setEffort(task, effortDraft === 0 ? null : effortDraft);
    setEffortDraft(null);
  }

  const className = [
    task.done ? "done" : "",
    state.dragId === task.id ? "dragging" : "",
    state.overId === task.id ? "drag-over" : "",
    state.highlightId === task.id ? "highlight" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li
      className={className || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        actions.dragOver(task);
      }}
      onDrop={(event) => {
        event.preventDefault();
        actions.drop(task);
      }}
    >
      <div className="task-row">
        <span
          className="drag-handle"
          draggable={!state.busy}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", task.id);
            actions.dragStart(task);
          }}
          onDragEnd={actions.dragEnd}
          title="拖拽调整顺序"
          aria-hidden="true"
        >
          ⠿
        </span>
        {task.children.length > 0 ? (
          <button
            type="button"
            className="collapse"
            onClick={() => actions.toggleExpand(task.id)}
            aria-expanded={expanded}
            aria-label={expanded ? "折叠子任务" : "展开子任务"}
          >
            {expanded ? "▾" : "▸"}
            <span>{task.children.length}</span>
          </button>
        ) : (
          <span className="collapse-slot" aria-hidden="true" />
        )}
        <input
          type="checkbox"
          checked={task.done}
          disabled={state.busy}
          onChange={() => actions.toggle(task)}
          aria-label={`标记「${task.title}」${task.done ? "未完成" : "完成"}`}
        />
        <div className="task-body">
          <p className="title">{task.title}</p>
          {badge && (
            <p className="meta">
              <span className={`countdown ${badge.tone}`}>{badge.label}</span>
            </p>
          )}
        </div>
        <div className="task-actions">
          {!task.parentId && (
            <button type="button" disabled={state.busy} onClick={() => actions.startSub(task)}>
              + 子任务
            </button>
          )}
          <button
            type="button"
            className={armed ? "danger armed" : "danger"}
            disabled={state.busy}
            onClick={() => actions.remove(task)}
          >
            {armed ? (task.children.length > 0 ? "确认连带删除" : "确认删除") : "删除"}
          </button>
        </div>
      </div>
      {!task.parentId && (
        <div className="fields">
          <input
            type="date"
            value={task.due ?? ""}
            disabled={state.busy}
            onChange={(event) => actions.setDue(task, event.target.value)}
            aria-label={`「${task.title}」的到期日`}
          />
          {task.due && (
            <input
              type="time"
              value={task.dueTime ?? ""}
              disabled={state.busy}
              onChange={(event) => actions.setDueTime(task, event.target.value)}
              aria-label={`「${task.title}」的具体截止时间`}
            />
          )}
          <div className="dots" role="group" aria-label={`「${task.title}」的优先级`}>
            {priorityLevels.map((level) => (
              <button
                key={level}
                type="button"
                className={task.priority === level ? "dot-btn active" : "dot-btn"}
                style={{ background: priorityColors[level] }}
                title={priorityNames[level]}
                aria-label={priorityNames[level]}
                aria-pressed={task.priority === level}
                disabled={state.busy}
                onClick={() => actions.setPriority(task, task.priority === level ? "" : level)}
              />
            ))}
          </div>
        </div>
      )}
      {!task.parentId && (
        <div className="effort">
          <input
            type="range"
            min={0}
            max={12}
            step={0.5}
            value={effortValue}
            disabled={state.busy}
            onChange={(event) => setEffortDraft(Number(event.target.value))}
            onPointerUp={commitEffort}
            onKeyUp={commitEffort}
            onBlur={commitEffort}
            aria-label={`「${task.title}」的预计工作量（小时）`}
          />
          <span>{effortValue === 0 ? "未估时" : `${effortValue} 小时`}</span>
        </div>
      )}
      {state.addingUnder === task.id && (
        <form
          className="sub-add"
          onSubmit={(event) => {
            event.preventDefault();
            actions.submitSub(task);
          }}
        >
          <input
            autoFocus
            value={state.subDraft}
            maxLength={200}
            placeholder="子任务标题，回车添加"
            onChange={(event) => actions.changeSubDraft(event.target.value)}
          />
          <button type="submit" disabled={state.busy || !state.subDraft.trim()}>
            添加
          </button>
          <button type="button" onClick={actions.cancelSub}>
            取消
          </button>
        </form>
      )}
      {expanded && task.children.length > 0 && (
        <ul>
          <li className="parent-label">属于「{task.title}」</li>
          {task.children.map((child) => (
            <TaskItem key={child.id} task={child} state={state} actions={actions} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function TaskPanel({ version, open }: TaskPanelProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"list" | "calendar">("list");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [addingUnder, setAddingUnder] = useState<string | null>(null);
  const [subDraft, setSubDraft] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch("/api/tasks");
        const body: unknown = await response.json();
        const parsed = z.array(taskSchema).safeParse(body);
        if (cancelled) return;
        if (response.ok && parsed.success) {
          setTasks(parsed.data);
          setFailed(false);
        } else {
          setFailed(true);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [version, reload]);

  useEffect(() => {
    if (!highlightId) return;
    const timer = setTimeout(() => setHighlightId(null), 2000);
    return () => clearTimeout(timer);
  }, [highlightId]);

  async function mutate(method: string, path: string, body?: unknown) {
    if (busy) return false;
    setBusy(true);
    setNotice("");
    setConfirmDelete(null);
    try {
      const response = await fetch(path, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) {
        setReload((value) => value + 1);
        return true;
      }
      setNotice("操作失败，请稍后重试。");
      return false;
    } catch {
      setNotice("网络异常，操作没有保存。");
      return false;
    } finally {
      setBusy(false);
    }
  }

  // 拖拽落定后只写回位置有变化的子任务，一次刷新。
  async function persistOrder(children: TaskView[]) {
    const changed = children.filter((child, index) => child.position !== index);
    if (changed.length === 0) return;
    setBusy(true);
    setNotice("");
    try {
      const results = await Promise.all(
        changed.map((child) =>
          fetch("/api/tasks/" + child.id, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ position: children.indexOf(child) }),
          }),
        ),
      );
      if (results.every((response) => response.ok)) setReload((value) => value + 1);
      else setNotice("排序没有保存，请重试。");
    } catch {
      setNotice("网络异常，排序没有保存。");
    } finally {
      setBusy(false);
    }
  }

  async function addRoot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    if (await mutate("POST", "/api/tasks", { title })) setDraft("");
  }

  function focusTask(task: TaskView) {
    setMode("list");
    setHighlightId(task.id);
    const byId = new Map(flatten(buildTree(tasks)).map((item) => [item.id, item]));
    const next = new Set(expanded);
    let parentId = task.parentId;
    while (parentId) {
      next.add(parentId);
      parentId = byId.get(parentId)?.parentId;
    }
    setExpanded(next);
  }

  const state: PanelState = {
    busy,
    confirmDelete,
    addingUnder,
    subDraft,
    expanded,
    dragId,
    overId,
    highlightId,
  };
  const actions: PanelActions = {
    toggle(task) {
      void mutate("PATCH", "/api/tasks/" + task.id, { done: !task.done });
    },
    setDue(task, due) {
      void mutate("PATCH", "/api/tasks/" + task.id, { due: due || null });
    },
    setDueTime(task, value) {
      void mutate("PATCH", "/api/tasks/" + task.id, { dueTime: value || null });
    },
    setPriority(task, value) {
      void mutate("PATCH", "/api/tasks/" + task.id, { priority: value || null });
    },
    setEffort(task, hours) {
      void mutate("PATCH", "/api/tasks/" + task.id, { effort: hours });
    },
    remove(task) {
      // 第一次点击进入确认态，避免误删；父任务会连带子任务一起删除。
      if (confirmDelete !== task.id) {
        setConfirmDelete(task.id);
        return;
      }
      void mutate("DELETE", "/api/tasks/" + task.id);
    },
    startSub(task) {
      setAddingUnder(task.id);
      setSubDraft("");
      setExpanded((previous) => new Set(previous).add(task.id));
    },
    changeSubDraft(value) {
      setSubDraft(value);
    },
    async submitSub(task) {
      const title = subDraft.trim();
      if (!title) return;
      if (await mutate("POST", "/api/tasks", { title, parentId: task.id })) {
        setAddingUnder(null);
        setSubDraft("");
      }
    },
    cancelSub() {
      setAddingUnder(null);
      setSubDraft("");
    },
    toggleExpand(id) {
      setExpanded((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    dragStart(task) {
      setDragId(task.id);
    },
    dragOver(task) {
      if (dragId && dragId !== task.id) setOverId(task.id);
    },
    drop(task) {
      const tree = buildTree(tasks);
      const flat = flatten(tree);
      const drag = flat.find((item) => item.id === dragId);
      setDragId(null);
      setOverId(null);
      if (!drag || drag.parentId !== task.parentId || drag.id === task.id) return;
      // 同层才能互换位置：主列表之间，或同一父任务的子任务之间。
      const siblings = drag.parentId
        ? flat.find((item) => item.id === drag.parentId)?.children
        : tree;
      if (!siblings) return;
      const next = siblings.filter((item) => item.id !== drag.id);
      next.splice(
        next.findIndex((item) => item.id === task.id),
        0,
        drag,
      );
      void persistOrder(next);
    },
    dragEnd() {
      setDragId(null);
      setOverId(null);
    },
  };

  const pending = tasks.filter((task) => !task.done).length;
  return (
    <aside id="task-panel" className={open ? "panel open" : "panel"} aria-label="任务清单">
      <div className="panel-head">
        <strong>任务清单</strong>
        <span>
          {pending} 待办 · {tasks.length - pending} 已完成
        </span>
      </div>
      <div className="panel-modes">
        <button
          type="button"
          className={mode === "list" ? "active" : undefined}
          onClick={() => setMode("list")}
        >
          列表
        </button>
        <button
          type="button"
          className={mode === "calendar" ? "active" : undefined}
          onClick={() => setMode("calendar")}
        >
          日历
        </button>
      </div>
      {notice && (
        <p className="panel-notice" role="alert">
          {notice}
        </p>
      )}
      {mode === "calendar" ? (
        <CalendarBoard tasks={buildTree(tasks)} onSelect={focusTask} />
      ) : (
        <>
          <form className="panel-add" onSubmit={addRoot}>
            <input
              value={draft}
              maxLength={200}
              placeholder="添加任务，回车确认"
              disabled={busy}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" disabled={busy || !draft.trim()}>
              添加
            </button>
          </form>
          {failed ? (
            <p className="panel-empty">清单加载失败，请稍后重试。</p>
          ) : tasks.length === 0 ? (
            <p className="panel-empty">还没有任务。在上方添加，或对小明说「帮我记一下买牛奶」。</p>
          ) : (
            <ul className="task-tree">
              {buildTree(tasks).map((task) => (
                <TaskItem key={task.id} task={task} state={state} actions={actions} />
              ))}
            </ul>
          )}
        </>
      )}
    </aside>
  );
}
