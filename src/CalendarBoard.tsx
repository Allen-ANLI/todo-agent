import { useState } from "react";
import { dueBadge, flatten, priorityColors, type TaskView } from "./task-view.ts";

interface CalendarBoardProps {
  tasks: TaskView[];
  onSelect(task: TaskView): void;
}

const weekdayNames = ["一", "二", "三", "四", "五", "六", "日"];

function formatDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function CalendarBoard({ tasks, onSelect }: CalendarBoardProps) {
  const all = flatten(tasks);
  const now = new Date();
  const today = formatDate(now);
  const [view, setView] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [selected, setSelected] = useState(today);

  const offset = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
  const days = new Date(view.year, view.month + 1, 0).getDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: offset }, () => null),
    ...Array.from({ length: days }, (_, index) =>
      formatDate(new Date(view.year, view.month, index + 1)),
    ),
  ];

  const byDue = new Map<string, TaskView[]>();
  for (const task of all) {
    if (!task.due) continue;
    const list = byDue.get(task.due) ?? [];
    list.push(task);
    byDue.set(task.due, list);
  }
  const dayTasks = (byDue.get(selected) ?? [])
    .slice()
    .sort((a, b) => (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99"));

  function shiftMonth(delta: number) {
    const next = new Date(view.year, view.month + delta, 1);
    setView({ year: next.getFullYear(), month: next.getMonth() });
  }

  return (
    <div className="calendar">
      <div className="calendar-head">
        <button type="button" onClick={() => shiftMonth(-1)} aria-label="上个月">
          ‹
        </button>
        <strong>
          {view.year} 年 {view.month + 1} 月
        </strong>
        <button type="button" onClick={() => shiftMonth(1)} aria-label="下个月">
          ›
        </button>
        <button
          type="button"
          onClick={() => {
            setView({ year: now.getFullYear(), month: now.getMonth() });
            setSelected(today);
          }}
        >
          今天
        </button>
      </div>
      <div className="calendar-grid">
        {weekdayNames.map((name) => (
          <span key={name} className="weekday">
            {name}
          </span>
        ))}
        {cells.map((date, index) =>
          date === null ? (
            <span key={`blank-${index}`} />
          ) : (
            <button
              key={date}
              type="button"
              className={["day", date === today ? "today" : "", date === selected ? "selected" : ""]
                .filter(Boolean)
                .join(" ")}
              onClick={() => setSelected(date)}
            >
              <span className="day-num">{Number(date.slice(8))}</span>
              <span className="day-dots">
                {(byDue.get(date) ?? [])
                  .filter((task) => !task.done)
                  .slice(0, 3)
                  .map((task) => (
                    <i
                      key={task.id}
                      style={{
                        background: task.priority ? priorityColors[task.priority] : "#9aa5b8",
                      }}
                    />
                  ))}
              </span>
            </button>
          ),
        )}
      </div>
      <div className="day-detail">
        <strong>
          {selected === today
            ? "今天"
            : `${Number(selected.slice(5, 7))} 月 ${Number(selected.slice(8))} 日`}{" "}
          · {dayTasks.length} 条到期
        </strong>
        {dayTasks.length === 0 ? (
          <p className="panel-empty">这天没有到期任务。</p>
        ) : (
          <ul>
            {dayTasks.map((task) => {
              const badge =
                !task.parentId && task.due && !task.done
                  ? dueBadge(task.due, task.dueTime)
                  : undefined;
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    className={task.done ? "done" : undefined}
                    onClick={() => onSelect(task)}
                  >
                    <i
                      className="dot"
                      style={{
                        background: task.priority ? priorityColors[task.priority] : "#9aa5b8",
                      }}
                    />
                    <span className="day-title">{task.title}</span>
                    {badge && <span className={`countdown ${badge.tone}`}>{badge.label}</span>}
                    <span className="day-time">{task.dueTime ?? "全天"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
