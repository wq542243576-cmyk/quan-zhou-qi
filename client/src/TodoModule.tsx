import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

export type TodosResponse = ApiResponse<typeof api, "getTodos">;
export type Todo = TodosResponse["items"][number];

const shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });
const CATEGORIES = ["工作", "生活", "学习", "购物", "健康", "灵感"] as const;
const PRIORITY_META: Record<Todo["priority"], { label: string; cls: string; weight: number }> = {
  high: { label: "高优", cls: "border-[var(--red)] text-[var(--red)] bg-[var(--red)]/10", weight: 3 },
  medium: { label: "中优", cls: "border-[var(--amber)] text-[var(--amber)] bg-[var(--amber)]/10", weight: 2 },
  low: { label: "低优", cls: "border-[var(--border)] text-[var(--dim)] bg-[var(--surface-alt)]", weight: 1 },
};
const REPEAT_LABEL: Record<Todo["repeat"], string> = {
  none: "一次性",
  daily: "每天重复",
  weekly: "每周重复",
  monthly: "每月重复",
};

function addDaysStr(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(due: string, today: string): number {
  const a = Date.parse(`${due}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round((a - b) / 86400000);
}

function formatDueBadge(due: string | null, today: string): { text: string; cls: string } | null {
  if (!due) return null;
  const diff = diffDays(due, today);
  if (diff < 0) return { text: `已逾期 ${Math.abs(diff)} 天 (${due.slice(5)})`, cls: "text-[var(--red)] font-medium" };
  if (diff === 0) return { text: "今天到期", cls: "text-[var(--amber)] font-medium" };
  if (diff === 1) return { text: "明天到期", cls: "text-[var(--accent)]" };
  return { text: `截止 ${due.slice(5)}`, cls: "text-[var(--dim)]" };
}

function fmtClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function TodoModule() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["todos"], queryFn: () => api.getTodos({}) });
  const today = q.data?.today ?? shanghaiDay.format(new Date());
  const items = q.data?.items ?? [];

  // Filters & view state
  const [view, setView] = useState<"active" | "today" | "high" | "repeat" | "done">("active");
  const [catFilter, setCatFilter] = useState("全部");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"smart" | "priority" | "due" | "newest">("smart");
  const [toast, setToast] = useState("");

  // Quick-add state
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<string>("工作");
  const [priority, setPriority] = useState<Todo["priority"]>("medium");
  const [dueDate, setDueDate] = useState<string>("");
  const [repeat, setRepeat] = useState<Todo["repeat"]>("none");
  const [note, setNote] = useState("");
  const [showMoreAdd, setShowMoreAdd] = useState(false);

  // Expanded / editing cards
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Built-in Pomodoro focus timer
  const [focusTodoId, setFocusTodoId] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState<"work" | "break">("work");
  const [secondsLeft, setSecondsLeft] = useState(25 * 60);
  const [timerRunning, setTimerRunning] = useState(false);

  const invalidate = () => void qc.invalidateQueries({ queryKey: ["todos"] });

  const addMut = useMutation({
    mutationFn: () =>
      api.upsertTodo({
        title: title.trim(),
        category,
        priority,
        dueDate: dueDate || null,
        repeat,
        note: note.trim(),
      }),
    onSuccess: (created) => {
      setTitle("");
      setNote("");
      setToast(`已添加待办：「${created.title}」`);
      invalidate();
    },
    onError: (e) => setToast(e instanceof Error ? e.message : "添加失败"),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) => api.toggleTodo({ id, done }),
    onSuccess: (res) => {
      if (res.cycled) {
        setToast(`已完成本次打卡！连续 ${res.item.streak} 次，已自动顺延至 ${res.item.dueDate}`);
      }
      invalidate();
    },
  });

  const patchMut = useMutation({
    mutationFn: (args: Parameters<typeof api.patchTodo>[0]) => api.patchTodo(args),
    onSuccess: invalidate,
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => api.deleteTodo({ id }),
    onSuccess: () => {
      setToast("已删除待办");
      invalidate();
    },
  });

  const clearDoneMut = useMutation({
    mutationFn: () => api.clearDoneTodos({}),
    onSuccess: (r) => {
      setToast(`已清空 ${r.removed} 条已完成待办`);
      invalidate();
    },
  });

  const focusTodo = useMemo(() => items.find((t) => t.id === focusTodoId) ?? null, [items, focusTodoId]);
  const timerHandled = useRef(false);
  const patchTodo = patchMut.mutate;

  useEffect(() => {
    if (!focusTodoId || focusTodo) return;
    setTimerRunning(false);
    setFocusTodoId(null);
    setFocusMode("work");
    setSecondsLeft(25 * 60);
  }, [focusTodoId, focusTodo]);

  useEffect(() => {
    if (!timerRunning) return;
    const id = setInterval(() => setSecondsLeft((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(id);
  }, [timerRunning, focusTodoId]);

  useEffect(() => {
    if (secondsLeft > 0) {
      timerHandled.current = false;
      return;
    }
    if (!timerRunning || !focusTodo || timerHandled.current) return;
    timerHandled.current = true;
    setTimerRunning(false);
    if (focusMode === "work") {
      patchTodo({ id: focusTodo.id, incrementPomodoro: true });
      setToast("🍅 专注完成！已自动记录 +1 个番茄钟，可以休息 5 分钟。");
      setFocusMode("break");
      setSecondsLeft(5 * 60);
    } else {
      setToast("☕ 休息结束，准备开始下一轮专注！");
      setFocusMode("work");
      setSecondsLeft(25 * 60);
    }
  }, [secondsLeft, timerRunning, focusMode, focusTodo, patchTodo]);

  // Stats
  const activeItems = useMemo(() => items.filter((t) => !t.done), [items]);
  const doneItems = useMemo(() => items.filter((t) => t.done), [items]);
  const overdueItems = useMemo(
    () => activeItems.filter((t) => t.dueDate && t.dueDate < today),
    [activeItems, today],
  );
  const todayItems = useMemo(
    () => activeItems.filter((t) => t.dueDate && t.dueDate <= today),
    [activeItems, today],
  );
  const doneTodayCount = useMemo(
    () => items.filter((t) => {
      const doneAt = t.doneAt ? Date.parse(t.doneAt) : NaN;
      return Number.isFinite(doneAt) && shanghaiDay.format(doneAt) === today;
    }).length,
    [items, today],
  );
  const totalPomodoros = useMemo(() => items.reduce((s, t) => s + t.pomodoros, 0), [items]);
  const todayTotal = todayItems.length + doneTodayCount;
  const todayPct = todayTotal > 0 ? Math.round((doneTodayCount / todayTotal) * 100) : 0;

  // Filtered & sorted list
  const visible = useMemo(() => {
    let list = items;
    if (view === "active") list = list.filter((t) => !t.done);
    else if (view === "today") list = todayItems;
    else if (view === "high") list = list.filter((t) => !t.done && t.priority === "high");
    else if (view === "repeat") list = list.filter((t) => !t.done && t.repeat !== "none");
    else if (view === "done") list = list.filter((t) => t.done);

    if (catFilter !== "全部") list = list.filter((t) => t.category === catFilter);
    if (search.trim()) {
      const kw = search.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(kw) ||
          t.note.toLowerCase().includes(kw) ||
          t.category.toLowerCase().includes(kw) ||
          t.subtasks.some((s) => s.text.toLowerCase().includes(kw)),
      );
    }

    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === "priority") {
        const pd = PRIORITY_META[b.priority].weight - PRIORITY_META[a.priority].weight;
        if (pd !== 0) return pd;
      } else if (sortBy === "due") {
        const da = a.dueDate ?? "9999-12-31";
        const db = b.dueDate ?? "9999-12-31";
        if (da !== db) return da.localeCompare(db);
      } else if (sortBy === "newest") {
        return b.createdAt.localeCompare(a.createdAt);
      } else {
        // Smart urgency: overdue -> due today -> priority -> nearest due -> newest
        const ua = a.dueDate && a.dueDate < today ? 3 : a.dueDate === today ? 2 : 0;
        const ub = b.dueDate && b.dueDate < today ? 3 : b.dueDate === today ? 2 : 0;
        if (ua !== ub) return ub - ua;
        const pd = PRIORITY_META[b.priority].weight - PRIORITY_META[a.priority].weight;
        if (pd !== 0) return pd;
        const da = a.dueDate ?? "9999-12-31";
        const db = b.dueDate ?? "9999-12-31";
        if (da !== db) return da.localeCompare(db);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [items, view, catFilter, search, sortBy, today, todayItems]);

  const startFocus = (t: Todo) => {
    setFocusTodoId(t.id);
    setFocusMode("work");
    setSecondsLeft(25 * 60);
    setTimerRunning(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const onQuickAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    addMut.mutate();
  };

  const pillCls = (on: boolean) =>
    `rounded-full border px-3 py-1 text-xs font-medium ${
      on
        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
        : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
    }`;

  return (
    <div>
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="font-serif-cn text-2xl font-bold">待办清单</h2>
          <span className="text-sm text-[var(--dim)]">优先级 · 子任务 · 周期打卡 · 番茄专注</span>
          <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs text-[var(--dim)]">
            未完成 {activeItems.length}
          </span>
        </div>
        {toast && <span className="text-xs text-[var(--accent)]">{toast}</span>}
      </div>

      {/* Stats Strip */}
      <div className="mb-4 grid gap-2.5 sm:grid-cols-4">
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-xs text-[var(--dim)]">今日推进</p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-serif-cn text-xl font-bold tabular-nums">
              {doneTodayCount} / {todayTotal}
            </span>
            <span className="text-xs text-[var(--accent)]">{todayPct}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-alt)]">
            <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${todayPct}%` }} />
          </div>
        </div>
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-xs text-[var(--dim)]">已逾期 / 高优</p>
          <p className="mt-1 font-serif-cn text-xl font-bold tabular-nums">
            <span className={overdueItems.length > 0 ? "text-[var(--red)]" : ""}>{overdueItems.length}</span>
            <span className="mx-1.5 text-sm font-normal text-[var(--dim)]">/</span>
            <span className="text-[var(--amber)]">{activeItems.filter((t) => t.priority === "high").length}</span>
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--dim)]">优先清空逾期与高优任务</p>
        </div>
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-xs text-[var(--dim)]">周期习惯</p>
          <p className="mt-1 font-serif-cn text-xl font-bold tabular-nums">
            {activeItems.filter((t) => t.repeat !== "none").length} 项
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--dim)]">勾选自动顺延并记录连击</p>
        </div>
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
          <p className="text-xs text-[var(--dim)]">累计专注</p>
          <p className="mt-1 font-serif-cn text-xl font-bold tabular-nums">🍅 {totalPomodoros}</p>
          <p className="mt-0.5 text-[11px] text-[var(--dim)]">每轮 25 分钟深度工作</p>
        </div>
      </div>

      {/* Active Pomodoro Focus Bar */}
      {focusTodo && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[var(--accent)]">
              {focusMode === "work" ? "🍅 正在番茄专注" : "☕ 短休恢复中"} · {focusTodo.category}
            </p>
            <p className="truncate text-sm font-semibold">{focusTodo.title}</p>
          </div>
          <div className="font-serif-cn text-2xl font-bold tabular-nums text-[var(--accent)]">
            {fmtClock(secondsLeft)}
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              className="rounded-lg bg-[var(--accent)] px-3 py-1 font-medium text-[var(--on-accent)]"
              onClick={() => setTimerRunning((v) => !v)}
            >
              {timerRunning ? "暂停" : "继续"}
            </button>
            <button
              type="button"
              className="rounded-lg border border-[var(--border)] px-2.5 py-1"
              onClick={() => {
                setTimerRunning(false);
                setSecondsLeft(focusMode === "work" ? 25 * 60 : 5 * 60);
              }}
            >
              重置
            </button>
            <button
              type="button"
              className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--accent)]"
              onClick={() => {
                if (focusMode === "work") {
                  patchMut.mutate({ id: focusTodo.id, incrementPomodoro: true });
                  setToast(`已为「${focusTodo.title}」手动记入 +1 🍅`);
                } else {
                  setFocusMode("work");
                }
                setTimerRunning(false);
                setSecondsLeft(25 * 60);
              }}
            >
              {focusMode === "work" ? "提前完成 +1🍅" : "结束休息"}
            </button>
            <button
              type="button"
              className="rounded-lg border border-[var(--border)] px-2 py-1 text-[var(--dim)]"
              onClick={() => {
                setTimerRunning(false);
                setFocusTodoId(null);
              }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Quick Add Form */}
      <form
        onSubmit={onQuickAdd}
        className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            maxLength={200}
            className="min-w-[220px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="写下要做的事，按回车快速添加…"
          />
          <button
            type="submit"
            disabled={addMut.isPending || !title.trim()}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            + 添加待办
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="分类"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>

          <select
            aria-label="优先级"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
            value={priority}
            onChange={(e) => setPriority(e.target.value as Todo["priority"])}
          >
            <option value="high">🔴 高优先级</option>
            <option value="medium">🟡 中优先级</option>
            <option value="low">⚪ 低优先级</option>
          </select>

          <select
            aria-label="重复周期"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value as Todo["repeat"])}
          >
            <option value="none">一次性</option>
            <option value="daily">每天重复</option>
            <option value="weekly">每周重复</option>
            <option value="monthly">每月重复</option>
          </select>

          <input
            type="date"
            aria-label="截止日期"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />

          <button
            type="button"
            className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)]"
            onClick={() => setDueDate(today)}
          >
            今天
          </button>
          <button
            type="button"
            className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)]"
            onClick={() => setDueDate(addDaysStr(today, 1))}
          >
            明天
          </button>
          <button
            type="button"
            className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)]"
            onClick={() => setDueDate(addDaysStr(today, 6))}
          >
            本周内
          </button>
          {dueDate && (
            <button
              type="button"
              className="text-[11px] text-[var(--dim)] underline"
              onClick={() => setDueDate("")}
            >
              清除日期
            </button>
          )}
          <button
            type="button"
            className="ml-auto text-xs text-[var(--accent)] underline"
            onClick={() => setShowMoreAdd((v) => !v)}
          >
            {showMoreAdd ? "收起备注" : "+ 添加备注"}
          </button>
        </div>

        {showMoreAdd && (
          <textarea
            rows={2}
            maxLength={1000}
            className="mt-2.5 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="补充背景、链接或验收标准（可选）"
          />
        )}
      </form>

      {/* View tabs + Category / Search / Sort */}
      <div className="mb-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="待办视图">
            <button type="button" className={pillCls(view === "active")} onClick={() => setView("active")}>
              📌 全部未完成 ({activeItems.length})
            </button>
            <button type="button" className={pillCls(view === "today")} onClick={() => setView("today")}>
              ☀️ 今日待办 ({todayItems.length})
            </button>
            <button type="button" className={pillCls(view === "high")} onClick={() => setView("high")}>
              🔥 高优先级 ({activeItems.filter((t) => t.priority === "high").length})
            </button>
            <button type="button" className={pillCls(view === "repeat")} onClick={() => setView("repeat")}>
              🔁 周期习惯 ({activeItems.filter((t) => t.repeat !== "none").length})
            </button>
            <button type="button" className={pillCls(view === "done")} onClick={() => setView("done")}>
              ✅ 已完成 ({doneItems.length})
            </button>
          </div>
          {view === "done" && doneItems.length > 0 && (
            <button
              type="button"
              disabled={clearDoneMut.isPending}
              className="text-xs text-[var(--red)] underline"
              onClick={() => clearDoneMut.mutate()}
            >
              清空已完成
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="search"
            aria-label="搜索待办"
            className="min-w-[160px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索标题、备注或子任务…"
          />
          <select
            aria-label="按分类筛选"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
          >
            <option value="全部">全部分类</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            aria-label="待办排序方式"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "smart" | "priority" | "due" | "newest")}
          >
            <option value="smart">智能紧急度</option>
            <option value="priority">按优先级</option>
            <option value="due">按截止日期</option>
            <option value="newest">按创建时间</option>
          </select>
        </div>
      </div>

      {/* List */}
      {q.isPending && <p className="py-12 text-center text-sm text-[var(--dim)]">正在加载待办清单…</p>}
      {!q.isPending && visible.length === 0 && (
        <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--dim)]">
          {view === "done"
            ? "还没有已完成的待办，勾选任务后会归档到这里。"
            : "当前视图下暂无待办，在上方输入一行按回车即可新建。"}
        </div>
      )}

      <div className="space-y-2.5">
        {visible.map((t) => (
          <TodoCard
            key={t.id}
            todo={t}
            today={today}
            expanded={expandedId === t.id}
            editing={editingId === t.id}
            togglePending={toggleMut.isPending}
            onToggleExpand={() => setExpandedId((cur) => (cur === t.id ? null : t.id))}
            onStartEdit={() => setEditingId((cur) => (cur === t.id ? null : t.id))}
            onSavedEdit={() => {
              setEditingId(null);
              invalidate();
            }}
            onToggleDone={(done) => toggleMut.mutate({ id: t.id, done })}
            onTogglePin={() => patchMut.mutate({ id: t.id, pinned: !t.pinned })}
            onAddSubtask={(text) => patchMut.mutate({ id: t.id, addSubtask: text })}
            onToggleSubtask={(subId) => patchMut.mutate({ id: t.id, toggleSubtaskId: subId })}
            onDeleteSubtask={(subId) => patchMut.mutate({ id: t.id, deleteSubtaskId: subId })}
            onStartFocus={() => startFocus(t)}
            onDelete={() => deleteMut.mutate(t.id)}
          />
        ))}
      </div>
    </div>
  );
}

function TodoCard({
  todo,
  today,
  expanded,
  editing,
  togglePending,
  onToggleExpand,
  onStartEdit,
  onSavedEdit,
  onToggleDone,
  onTogglePin,
  onAddSubtask,
  onToggleSubtask,
  onDeleteSubtask,
  onStartFocus,
  onDelete,
}: {
  todo: Todo;
  today: string;
  expanded: boolean;
  editing: boolean;
  togglePending: boolean;
  onToggleExpand: () => void;
  onStartEdit: () => void;
  onSavedEdit: () => void;
  onToggleDone: (done: boolean) => void;
  onTogglePin: () => void;
  onAddSubtask: (text: string) => void;
  onToggleSubtask: (subId: string) => void;
  onDeleteSubtask: (subId: string) => void;
  onStartFocus: () => void;
  onDelete: () => void;
}) {
  const [subInput, setSubInput] = useState("");
  const [editTitle, setEditTitle] = useState(todo.title);
  const [editNote, setEditNote] = useState(todo.note);
  const [editCat, setEditCat] = useState(todo.category);
  const [editPrio, setEditPrio] = useState<Todo["priority"]>(todo.priority);
  const [editDue, setEditDue] = useState(todo.dueDate ?? "");
  const [editRepeat, setEditRepeat] = useState<Todo["repeat"]>(todo.repeat);

  useEffect(() => {
    if (!editing) return;
    setEditTitle(todo.title);
    setEditNote(todo.note);
    setEditCat(todo.category);
    setEditPrio(todo.priority);
    setEditDue(todo.dueDate ?? "");
    setEditRepeat(todo.repeat);
  }, [editing, todo]);

  const editMut = useMutation({
    mutationFn: () =>
      api.upsertTodo({
        id: todo.id,
        title: editTitle.trim(),
        note: editNote.trim(),
        category: editCat,
        priority: editPrio,
        dueDate: editDue || null,
        repeat: editRepeat,
      }),
    onSuccess: onSavedEdit,
  });

  const dueBadge = formatDueBadge(todo.dueDate, today);
  const pMeta = PRIORITY_META[todo.priority];
  const subDone = todo.subtasks.filter((s) => s.done).length;
  const subTotal = todo.subtasks.length;
  const isOverdue = !todo.done && !!todo.dueDate && todo.dueDate < today;

  return (
    <article
      className={`rounded-[var(--radius)] border bg-[var(--surface)] p-3.5 transition ${
        isOverdue
          ? "border-[var(--red)]/60"
          : todo.pinned
            ? "border-[var(--accent)]"
            : "border-[var(--border)]"
      } ${todo.done ? "opacity-60" : ""}`}
    >
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          aria-label={`标记 ${todo.title} 完成`}
          checked={todo.done}
          disabled={togglePending}
          onChange={(e) => onToggleDone(e.target.checked)}
          className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {todo.pinned && <span className="text-xs text-[var(--accent)]" title="已置顶">📌</span>}
            <h3 className={`text-sm font-semibold leading-snug ${todo.done ? "line-through" : ""}`}>
              {todo.title}
            </h3>
            <span className={`rounded border px-1.5 py-0.5 text-[11px] ${pMeta.cls}`}>{pMeta.label}</span>
            <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--dim)]">
              {todo.category}
            </span>
            {todo.repeat !== "none" && (
              <span className="rounded bg-[var(--accent)]/12 px-1.5 py-0.5 text-[11px] text-[var(--accent)]">
                🔁 {REPEAT_LABEL[todo.repeat]}{todo.streak > 0 ? ` · 连击 ${todo.streak}` : ""}
              </span>
            )}
            {todo.pomodoros > 0 && (
              <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--dim)]">
                🍅 {todo.pomodoros}
              </span>
            )}
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {dueBadge && <span className={dueBadge.cls}>{dueBadge.text}</span>}
            {subTotal > 0 && (
              <button type="button" className="text-[var(--accent)] hover:underline" onClick={onToggleExpand}>
                子任务 {subDone}/{subTotal}
              </button>
            )}
            {todo.note && !expanded && (
              <span className="line-clamp-1 text-[var(--dim)]">{todo.note}</span>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--dim)]">
            {!todo.done && (
              <button type="button" className="rounded-full border border-[var(--border)] px-2.5 py-0.5 hover:text-[var(--text)]" onClick={onStartFocus}>
                🍅 专注
              </button>
            )}
            <button type="button" className="rounded-full border border-[var(--border)] px-2.5 py-0.5 hover:text-[var(--text)]" onClick={onToggleExpand}>
              {expanded ? "收起子任务" : subTotal > 0 ? `子任务 (${subDone}/${subTotal})` : "+ 子任务"}
            </button>
            <button type="button" className="rounded-full border border-[var(--border)] px-2.5 py-0.5 hover:text-[var(--text)]" onClick={onTogglePin}>
              {todo.pinned ? "取消置顶" : "置顶"}
            </button>
            <button type="button" className="hover:underline" onClick={onStartEdit}>
              {editing ? "取消编辑" : "编辑"}
            </button>
            <button type="button" className="text-[var(--red)] hover:underline" onClick={onDelete}>
              删除
            </button>
          </div>

          {/* Inline Edit Panel */}
          {editing && (
            <form
              className="mt-3 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-xs"
              onSubmit={(e) => {
                e.preventDefault();
                if (!editTitle.trim()) return;
                editMut.mutate();
              }}
            >
              <input
                type="text"
                maxLength={200}
                className="w-full rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
              <textarea
                rows={2}
                maxLength={1000}
                className="w-full rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="备注说明…"
              />
              <div className="flex flex-wrap gap-2">
                <select className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={editCat} onChange={(e) => setEditCat(e.target.value)}>
                  {[...new Set([...CATEGORIES, todo.category])].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <select className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={editPrio} onChange={(e) => setEditPrio(e.target.value as Todo["priority"])}>
                  <option value="high">高优</option><option value="medium">中优</option><option value="low">低优</option>
                </select>
                <select className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={editRepeat} onChange={(e) => setEditRepeat(e.target.value as Todo["repeat"])}>
                  <option value="none">一次性</option><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option>
                </select>
                <input type="date" className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1" value={editDue} onChange={(e) => setEditDue(e.target.value)} />
                <button type="submit" disabled={editMut.isPending} className="ml-auto rounded bg-[var(--accent)] px-3 py-1 font-medium text-[var(--on-accent)]">
                  保存
                </button>
              </div>
            </form>
          )}

          {/* Expanded Notes + Subtask Checklist */}
          {expanded && (
            <div className="mt-3 rounded-lg bg-[var(--surface-alt)] p-3 text-xs">
              {todo.note && <p className="mb-2 whitespace-pre-line text-[var(--dim)]">{todo.note}</p>}
              {todo.subtasks.length > 0 && (
                <ul className="mb-2 space-y-1.5">
                  {todo.subtasks.map((s) => (
                    <li key={s.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={s.done}
                        onChange={() => onToggleSubtask(s.id)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                      <span className={`flex-1 ${s.done ? "line-through text-[var(--dim)]" : ""}`}>{s.text}</span>
                      <button
                        type="button"
                        className="text-[var(--dim)] hover:text-[var(--red)]"
                        onClick={() => onDeleteSubtask(s.id)}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!subInput.trim()) return;
                  onAddSubtask(subInput.trim());
                  setSubInput("");
                }}
              >
                <input
                  type="text"
                  maxLength={200}
                  className="flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs"
                  value={subInput}
                  onChange={(e) => setSubInput(e.target.value)}
                  placeholder="添加子步骤，按回车保存…"
                />
                <button type="submit" className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 font-medium">
                  添加
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
