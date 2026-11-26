import { compareByUrgency, readExtras, type Task, type TaskExtras } from "../shared/task.ts";

export interface TaskView extends TaskExtras {
  id: string;
  title: string;
  done: boolean;
  children: TaskView[];
}

export const priorityColors = { high: "#e5484d", medium: "#f0a020", low: "#7b8794" };
export const priorityNames = { high: "高优先级", medium: "中优先级", low: "低优先级" };

const byPosition = (a: TaskView, b: TaskView) =>
  (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);

// 拖拽过的列表（存在 position）固定为手动顺序；新任务的 position 由存储按紧迫度分配。
function sortGroup(items: TaskView[]) {
  const manual = items.some((item) => item.position !== undefined);
  items.sort(manual ? byPosition : compareByUrgency);
}

export function buildTree(tasks: Task[]): TaskView[] {
  const views = new Map<string, TaskView>();
  for (const task of tasks) {
    views.set(task.id, {
      id: task.id,
      title: task.title,
      done: task.done,
      ...readExtras(task),
      children: [],
    });
  }

  const roots: TaskView[] = [];
  for (const view of views.values()) {
    const parent = view.parentId ? views.get(view.parentId) : undefined;
    if (parent) parent.children.push(view);
    else roots.push(view);
  }

  for (const view of views.values()) sortGroup(view.children);
  sortGroup(roots);
  return roots;
}

export function flatten(roots: TaskView[]): TaskView[] {
  return roots.flatMap((root) => [root, ...flatten(root.children)]);
}

// 倒计时徽标：数字 + 越近越红的色阶；只给日期时按当天结束计算。
export function dueBadge(due: string, dueTime?: string) {
  const [year, month, day] = due.split("-").map(Number);
  const target = new Date(year, month - 1, day);
  if (dueTime) {
    const [hour, minute] = dueTime.split(":").map(Number);
    target.setHours(hour, minute, 0, 0);
  } else {
    target.setHours(23, 59, 59, 999);
  }

  const now = new Date();
  const remaining = target.getTime() - now.getTime();
  if (remaining < 0) {
    const overdueDays = Math.floor(-remaining / 86_400_000);
    if (overdueDays >= 1) return { label: `逾期 ${overdueDays} 天`, tone: "overdue" };
    const overdueHours = Math.floor(-remaining / 3_600_000);
    if (overdueHours >= 1) return { label: `逾期 ${overdueHours} 小时`, tone: "overdue" };
    return { label: `逾期 ${Math.max(1, Math.floor(-remaining / 60_000))} 分钟`, tone: "overdue" };
  }

  const minutes = Math.floor(remaining / 60_000);
  if (minutes < 60) return { label: `剩 ${minutes} 分钟`, tone: "urgent" };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { label: `剩 ${hours} 小时`, tone: "urgent" };

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetStart = new Date(year, month - 1, day);
  const days = Math.round((targetStart.getTime() - todayStart.getTime()) / 86_400_000);
  if (days < 3) return { label: `剩 ${days} 天`, tone: "soon" };
  if (days < 7) return { label: `剩 ${days} 天`, tone: "week" };
  return { label: `剩 ${days} 天`, tone: "later" };
}
