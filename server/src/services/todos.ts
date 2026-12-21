import crypto from "node:crypto";
import { z } from "zod";
import { get as getSetting, put as putSetting } from "../db";

export const todoPriorityEnum = z.enum(["high", "medium", "low"]);
export const todoRepeatEnum = z.enum(["none", "daily", "weekly", "monthly"]);

export const dueDateSchema = z.iso.date("请填写有效日期，格式为 YYYY-MM-DD");

export const subtaskSchema = z.object({
  id: z.string(),
  text: z.string().min(1).max(200),
  done: z.boolean().default(false),
});

export const todoItemSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(200),
  note: z.string().max(1000).default(""),
  category: z.string().max(30).default("工作"),
  priority: todoPriorityEnum.default("medium"),
  dueDate: dueDateSchema.nullable().default(null),
  repeat: todoRepeatEnum.default("none"),
  pinned: z.boolean().default(false),
  done: z.boolean().default(false),
  doneAt: z.string().nullable().default(null),
  subtasks: z.array(subtaskSchema).max(30).default([]),
  pomodoros: z.number().int().min(0).default(0),
  streak: z.number().int().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type TodoItem = z.infer<typeof todoItemSchema>;

const TODOS_KEY = "user_todos_v1";

const shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });

function advanceDate(dateStr: string | null, repeat: TodoItem["repeat"], today: string): string {
  function nextPeriod(base: string) {
    const d = new Date(`${base}T00:00:00Z`);
    if (repeat === "monthly") {
      const day = d.getUTCDate();
      d.setUTCMonth(d.getUTCMonth() + 2, 0); // 目标月最后一天
      d.setUTCDate(Math.min(day, d.getUTCDate()));
    } else {
      d.setUTCDate(d.getUTCDate() + (repeat === "weekly" ? 7 : 1));
    }
    if (d.getUTCFullYear() > 9999) throw new Error("下次到期日超出支持范围");
    return d.toISOString().slice(0, 10);
  }
  const next = nextPeriod(dateStr ?? today);
  return next <= today ? nextPeriod(today) : next;
}

export function listTodos(): TodoItem[] {
  const raw = getSetting(TODOS_KEY);
  if (!raw) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    const items: TodoItem[] = [];
    for (const row of rows) {
      const parsed = todoItemSchema.safeParse(row);
      if (parsed.success) items.push(parsed.data);
    }
    return items;
  } catch {
    return [];
  }
}

function saveTodos(list: TodoItem[]) {
  putSetting(TODOS_KEY, JSON.stringify(list));
}

export function upsertTodoItem(input: {
  id?: string | null;
  title: string;
  note?: string;
  category?: string;
  priority?: "high" | "medium" | "low";
  dueDate?: string | null;
  repeat?: "none" | "daily" | "weekly" | "monthly";
  pinned?: boolean;
  subtasks?: { id?: string; text: string; done?: boolean }[];
}): TodoItem {
  const list = listTodos();
  const now = new Date().toISOString();
  if (input.dueDate != null) dueDateSchema.parse(input.dueDate);
  const cleanTitle = input.title.trim();
  if (!cleanTitle) throw new Error("待办标题不能为空");

  const normSubtasks = (input.subtasks ?? [])
    .filter((s) => s.text.trim().length > 0)
    .slice(0, 30)
    .map((s) => ({
      id: s.id || crypto.randomUUID().slice(0, 8),
      text: s.text.trim().slice(0, 200),
      done: !!s.done,
    }));

  if (input.id) {
    const idx = list.findIndex((t) => t.id === input.id);
    if (idx !== -1) {
      const prev = list[idx]!;
      const updated: TodoItem = {
        ...prev,
        title: cleanTitle.slice(0, 200),
        note: (input.note ?? prev.note).slice(0, 1000),
        category: (input.category ?? prev.category).trim().slice(0, 30) || "工作",
        priority: input.priority ?? prev.priority,
        dueDate: input.dueDate === undefined ? prev.dueDate : input.dueDate || null,
        repeat: input.repeat ?? prev.repeat,
        pinned: input.pinned === undefined ? prev.pinned : input.pinned,
        subtasks: input.subtasks === undefined ? prev.subtasks : normSubtasks,
        updatedAt: now,
      };
      list[idx] = updated;
      saveTodos(list);
      return updated;
    }
  }

  const created: TodoItem = {
    id: crypto.randomUUID(),
    title: cleanTitle.slice(0, 200),
    note: (input.note ?? "").slice(0, 1000),
    category: (input.category ?? "工作").trim().slice(0, 30) || "工作",
    priority: input.priority ?? "medium",
    dueDate: input.dueDate || null,
    repeat: input.repeat ?? "none",
    pinned: !!input.pinned,
    done: false,
    doneAt: null,
    subtasks: normSubtasks,
    pomodoros: 0,
    streak: 0,
    createdAt: now,
    updatedAt: now,
  };
  list.unshift(created);
  saveTodos(list);
  return created;
}

export function toggleTodoItem(id: string, done: boolean): { item: TodoItem; cycled: boolean } {
  const list = listTodos();
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) throw new Error("待办不存在");
  const prev = list[idx]!;
  const now = new Date().toISOString();

  // For recurring tasks, checking off advances dueDate to the next cycle and increments streak!
  if (prev.repeat !== "none" && !done && !prev.done) return { item: prev, cycled: false };
  if (done && prev.repeat !== "none") {
    const today = shanghaiDay.format(Date.parse(now));
    const last = prev.doneAt ? Date.parse(prev.doneAt) : NaN;
    if (Number.isFinite(last) && shanghaiDay.format(last) === today) {
      return { item: prev, cycled: false };
    }
    const nextDue = advanceDate(prev.dueDate, prev.repeat, today);
    const updated: TodoItem = {
      ...prev,
      done: false,
      doneAt: now,
      dueDate: nextDue,
      streak: prev.streak + 1,
      subtasks: prev.subtasks.map((s) => ({ ...s, done: false })),
      updatedAt: now,
    };
    list[idx] = updated;
    saveTodos(list);
    return { item: updated, cycled: true };
  }

  const updated: TodoItem = {
    ...prev,
    done,
    doneAt: done ? now : null,
    updatedAt: now,
  };
  list[idx] = updated;
  saveTodos(list);
  return { item: updated, cycled: false };
}

export function patchTodoQuick(
  id: string,
  patch: {
    pinned?: boolean;
    addSubtask?: string;
    toggleSubtaskId?: string;
    deleteSubtaskId?: string;
    incrementPomodoro?: boolean;
  },
): TodoItem {
  const list = listTodos();
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) throw new Error("待办不存在");
  const prev = list[idx]!;
  let subtasks = [...prev.subtasks];

  if (patch.addSubtask && patch.addSubtask.trim()) {
    subtasks.push({
      id: crypto.randomUUID().slice(0, 8),
      text: patch.addSubtask.trim().slice(0, 200),
      done: false,
    });
  }
  if (patch.toggleSubtaskId) {
    subtasks = subtasks.map((s) => (s.id === patch.toggleSubtaskId ? { ...s, done: !s.done } : s));
  }
  if (patch.deleteSubtaskId) {
    subtasks = subtasks.filter((s) => s.id !== patch.deleteSubtaskId);
  }

  const updated: TodoItem = {
    ...prev,
    pinned: patch.pinned !== undefined ? patch.pinned : prev.pinned,
    pomodoros: patch.incrementPomodoro ? prev.pomodoros + 1 : prev.pomodoros,
    subtasks: subtasks.slice(0, 30),
    updatedAt: new Date().toISOString(),
  };
  list[idx] = updated;
  saveTodos(list);
  return updated;
}

export function deleteTodoItem(id: string): { ok: boolean } {
  const list = listTodos();
  const next = list.filter((t) => t.id !== id);
  saveTodos(next);
  return { ok: true };
}

export function clearDoneTodos(): { removed: number } {
  const list = listTodos();
  const next = list.filter((t) => !t.done);
  const removed = list.length - next.length;
  saveTodos(next);
  return { removed };
}
