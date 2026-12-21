import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import { safeHref } from "./safeHref";

export type MustWatchCard = {
  id: string;
  tag: string;
  title: string;
  summary: string;
  url?: string | null;
  targetTab?: "todos" | "benefits" | "ai_plans" | "deals" | "hotspot" | "github";
};

type Dash = ApiResponse<typeof api, "getDashboard">;
type WeatherData = ApiResponse<typeof api, "getWeather">;
type TodosData = ApiResponse<typeof api, "getTodos">;

type WeatherKind = "sunny" | "partly" | "cloudy" | "fog" | "rain" | "snow" | "storm";

function classifyWeather(desc: string): WeatherKind {
  if (/雷/.test(desc)) return "storm";
  if (/雪|冰雹/.test(desc)) return "snow";
  if (/雨/.test(desc)) return "rain";
  if (/雾|霾/.test(desc)) return "fog";
  if (/晴间多云/.test(desc)) return "partly";
  if (/多云|阴/.test(desc)) return "cloudy";
  return "sunny";
}

function weatherIcon(kind: WeatherKind): string {
  switch (kind) {
    case "sunny":
      return "☀️";
    case "partly":
      return "⛅";
    case "cloudy":
      return "☁️";
    case "fog":
      return "🌫️";
    case "rain":
      return "🌧️";
    case "snow":
      return "❄️";
    case "storm":
      return "⛈️";
  }
}

const RAIN_DROPS = Array.from({ length: 18 }, (_, i) => ({
  left: `${(i * 5.7 + 2) % 98}%`,
  delay: `${(i * 0.17) % 1.4}s`,
  duration: `${0.75 + (i % 4) * 0.16}s`,
  height: `${12 + (i % 3) * 6}px`,
}));

const SNOW_FLAKES = Array.from({ length: 16 }, (_, i) => ({
  left: `${(i * 6.3 + 3) % 96}%`,
  delay: `${(i * 0.42) % 4.2}s`,
  duration: `${3.6 + (i % 4) * 0.9}s`,
  size: `${4 + (i % 3) * 2}px`,
}));

export function WeatherScene({ description }: { description: string }) {
  const kind = classifyWeather(description || "晴");
  return (
    <div className={`wx-scene wx-${kind}`} aria-hidden="true">
      {(kind === "sunny" || kind === "partly") && (
        <>
          <span className="wx-sun-glow" />
          <span className="wx-sun-rays" />
        </>
      )}
      {(kind === "partly" || kind === "cloudy" || kind === "rain" || kind === "storm") && (
        <>
          <span className="wx-cloud wx-cloud-1" />
          <span className="wx-cloud wx-cloud-2" />
        </>
      )}
      {kind === "fog" && (
        <>
          <span className="wx-fog-band wx-fog-1" />
          <span className="wx-fog-band wx-fog-2" />
        </>
      )}
      {(kind === "rain" || kind === "storm") &&
        RAIN_DROPS.map((d, idx) => (
          <span
            key={idx}
            className="wx-rain-drop"
            style={{
              left: d.left,
              height: d.height,
              animationDelay: d.delay,
              animationDuration: d.duration,
            }}
          />
        ))}
      {kind === "snow" &&
        SNOW_FLAKES.map((s, idx) => (
          <span
            key={idx}
            className="wx-snow-flake"
            style={{
              left: s.left,
              width: s.size,
              height: s.size,
              animationDelay: s.delay,
              animationDuration: s.duration,
            }}
          />
        ))}
      {kind === "storm" && <span className="wx-flash" />}
    </div>
  );
}

function useLiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const timeText = now.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const dateText = now.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  const h = now.getHours();
  const greeting = h < 6 ? "夜深了" : h < 11 ? "早上好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好";
  return { timeText, dateText, greeting };
}

export function useCityPending() {
  return useIsMutating({ mutationKey: ["setCity"] }) > 0;
}

async function saveCity(input: ApiRequest<typeof api, "setCity"> | "auto") {
  if (input !== "auto") return { ...await api.setCity(input), viaIp: false };
  let location: ApiResponse<typeof api, "reverseLocation">;
  let viaIp = false;
  try {
    const { coords } = await new Promise<GeolocationPosition>((resolve, reject) => {
      if (!navigator.geolocation) return reject();
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        timeout: 6000, maximumAge: 300000, enableHighAccuracy: false,
      });
    });
    location = await api.reverseLocation({ latitude: coords.latitude, longitude: coords.longitude });
  } catch {
    viaIp = true;
    location = await api.detectIpLocation({}).catch(() => {
      throw Error("自动定位失败，请稍后重试或手动选择地区。");
    });
  }
  const { label: city, latitude, longitude } = location;
  const saved = await api.setCity({ city, latitude, longitude }).catch(() => {
    throw Error("已定位，但保存地区失败，请重试。");
  });
  return { ...saved, viaIp };
}

function useSaveCity(onSaved: (city: string, automatic: boolean) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["setCity"],
    mutationFn: saveCity,
    onSuccess: async ({ city }, input) => {
      onSaved(city, input === "auto");
      await qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
}

function AutoLocationButton({ save, currentCity }: { save: ReturnType<typeof useSaveCity>; currentCity: string }) {
  const pending = useCityPending();
  return (
    <>
      <button
        type="button"
        className="shrink-0 text-xs font-medium text-[var(--accent)] hover:underline"
        disabled={pending}
        onClick={() => save.mutate("auto")}
      >
        {save.isPending && save.variables === "auto" ? "定位中…" : "📍 自动定位"}
      </button>
      {save.data?.viaIp && save.data.city === currentCity && (
        <p role="status" className="basis-full text-xs text-[var(--dim)]">
          已通过网络定位到：{save.data.city}，可手动微调区县。
        </p>
      )}
      {save.error && <p role="alert" className="basis-full text-xs text-[var(--red)]">{save.error.message}</p>}
    </>
  );
}

export function CityInlineForm({ currentCity, onSaved, onClose }: {
  currentCity: string; onSaved: () => void; onClose?: () => void;
}) {
  const [input, setInput] = useState(currentCity);
  useEffect(() => setInput(currentCity), [currentCity]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const pending = useCityPending();
  const save = useSaveCity((city, automatic) => {
    setInput(city);
    setEditing(false);
    onSaved();
    if (!automatic) onClose?.();
  });
  const keyword = input.trim();
  useEffect(() => {
    setQuery("");
    if (!editing || !keyword || pending) return;
    const timer = setTimeout(() => setQuery(keyword), 350);
    return () => clearTimeout(timer);
  }, [keyword, editing, pending]);
  const matches = useQuery({
    queryKey: ["locations", query],
    queryFn: () => api.searchLocations({ query, autocomplete: true }),
    enabled: !!query,
    staleTime: 300_000,
    retry: false,
  });
  const submit = () => {
    if (pending) return;
    if (keyword === currentCity || keyword === save.data?.city) onClose?.();
    else save.mutate({ city: keyword });
  };
  return (
    <div className="mt-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <input
          name="city"
          value={input}
          readOnly={pending}
          onChange={e => {
            save.reset();
            setInput(e.target.value);
            setEditing(true);
          }}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          autoComplete="off"
          placeholder="输入省、市、区或县"
          maxLength={60}
          aria-label="天气地区"
          className="min-w-0 flex-1 basis-36 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[var(--text)]"
        />
        <button
          type="button"
          className="rounded-lg bg-[var(--accent)] px-3 py-1.5 font-medium text-[var(--on-accent)]"
          disabled={pending}
          onClick={submit}
        >
          {save.isPending && save.variables !== "auto" ? "保存中…" : "保存地区"}
        </button>
        <AutoLocationButton save={save} currentCity={currentCity} />
      </div>
      {editing && query && query === keyword && !pending && (
        <div className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
          {matches.data?.length ? matches.data.map(({ label, latitude, longitude }) => (
            <button
              type="button" key={label}
              className="block w-full px-3 py-2 text-left hover:bg-[var(--surface-alt)] focus:bg-[var(--surface-alt)]"
              onClick={() => save.mutate({ city: label, latitude, longitude })}
            >
              {label}
            </button>
          )) : (
            <p className="p-2 text-xs" role="status">
              {matches.isFetching ? "正在查找地区…" : "暂未找到候选地区，可按回车直接保存"}
            </p>
          )}
        </div>
      )}
      <p className="mt-1 text-xs text-[var(--dim)]" role="status">
        {save.isSuccess && input === save.data.city && "已保存地区 · "}
        地区数据 © <a className="underline" href={safeHref("https://www.openstreetmap.org/copyright")} target="_blank" rel="noreferrer">OpenStreetMap 贡献者</a>
      </p>
    </div>
  );
}

export function WeatherBar({
  city,
  weather,
  weatherPending,
  onSaved,
}: {
  city: string;
  weather?: WeatherData;
  weatherPending: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const cityPending = useCityPending();
  const desc = weather?.description || "";
  const kind = classifyWeather(desc || "晴");

  return (
    <div className="weather-card relative overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      {desc && <WeatherScene description={desc} />}
      <div className="relative z-[1] flex flex-wrap items-center justify-between gap-2 text-sm">
        {weather?.temperature !== null && weather?.temperature !== undefined ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-lg" aria-hidden="true">
              {weatherIcon(kind)}
            </span>
            <span className="font-semibold">{weather.location || city}</span>
            <span className="font-serif-cn text-lg font-bold text-[var(--accent)]">
              {Math.round(weather.temperature)}°C
            </span>
            <span>{weather.description}</span>
            {weather.low !== null && weather.high !== null && (
              <span className="text-xs text-[var(--dim)]">
                {Math.round(weather.low)}° ~ {Math.round(weather.high)}°
              </span>
            )}
            {weather.precipitationChance !== null && weather.precipitationChance > 0 && (
              <span className="text-xs text-[var(--dim)]">降水 {weather.precipitationChance}%</span>
            )}
            {weather.wind && <span className="text-xs text-[var(--dim)]">风速 {weather.wind}</span>}
          </div>
        ) : (
          <span className="text-[var(--dim)]">
            {weatherPending ? "正在获取实时天气…" : city ? `${city} · ${weather?.error || "天气暂不可用"}` : "未设置所在城市"}
          </span>
        )}
        <button
          className="text-xs text-[var(--accent)] underline"
          disabled={cityPending}
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? "收起" : city ? "切换城市" : "设置城市看天气"}
        </button>
      </div>
      {editing && (
        <div className="relative z-[1]">
          <CityInlineForm
            currentCity={city}
            onSaved={onSaved}
            onClose={() => setEditing(false)}
          />
        </div>
      )}
    </div>
  );
}

export function HomeModule({
  data,
  weather,
  weatherPending,
  mustWatch,
  todos,
  onSaved,
  onNavigate,
}: {
  data: Dash;
  weather?: WeatherData;
  weatherPending: boolean;
  mustWatch: MustWatchCard[];
  todos?: TodosData;
  onSaved: () => void;
  onNavigate: (tab: "todos" | "benefits" | "ai_plans" | "deals" | "hotspot" | "github" | "favs") => void;
}) {
  const qc = useQueryClient();
  const { timeText, dateText, greeting } = useLiveClock();
  const [editingCity, setEditingCity] = useState(false);
  const cityPending = useCityPending();
  const quickLocation = useSaveCity(onSaved);
  const [quickTodo, setQuickTodo] = useState("");

  const today = todos?.today ?? data.today;
  const activeTodos = useMemo(() => {
    const list = (todos?.items ?? []).filter((t) => !t.done);
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const ua = a.dueDate && a.dueDate < today ? 3 : a.dueDate === today ? 2 : 0;
      const ub = b.dueDate && b.dueDate < today ? 3 : b.dueDate === today ? 2 : 0;
      if (ua !== ub) return ub - ua;
      const pw = { high: 3, medium: 2, low: 1 };
      if (pw[a.priority] !== pw[b.priority]) return pw[b.priority] - pw[a.priority];
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [todos, today]);

  const addTodoMut = useMutation({
    mutationFn: (title: string) => api.upsertTodo({ title, dueDate: today, priority: "medium", category: "工作" }),
    onSuccess: () => {
      setQuickTodo("");
      void qc.invalidateQueries({ queryKey: ["todos"] });
    },
  });

  const toggleTodoMut = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) => api.toggleTodo({ id, done }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["todos"] }),
  });

  const desc = weather?.description || "";
  const kind = classifyWeather(desc || "晴");

  return (
    <div className="space-y-5">
      {/* Hero: Live Time + Region + Animated Weather */}
      <section className="weather-card relative overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        {desc && <WeatherScene description={desc} />}
        <div className="relative z-[1] grid gap-5 lg:grid-cols-[1.15fr_1fr] lg:items-center">
          <div>
            <p className="text-xs font-medium tracking-wide text-[var(--accent)]">{greeting} · 全周期首页</p>
            <div className="mt-1 font-serif-cn text-4xl font-bold tracking-tight tabular-nums sm:text-5xl">
              {timeText}
            </div>
            <p className="mt-1.5 text-sm text-[var(--dim)]">{dateText}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-[var(--surface-alt)] px-3 py-1 font-medium">
                📍 {weather?.location || data.city || "未设置地区"}
              </span>
              <button
                className="text-xs text-[var(--accent)] underline"
                disabled={cityPending}
                onClick={() => {
                  quickLocation.reset();
                  setEditingCity((v) => !v);
                }}
              >
                {editingCity ? "取消" : data.city ? "更换地区" : "立即设置城市"}
              </button>
              {!editingCity && <AutoLocationButton save={quickLocation} currentCity={data.city} />}
            </div>
            {editingCity && (
              <CityInlineForm
                currentCity={data.city}
                onSaved={onSaved}
                onClose={() => setEditingCity(false)}
              />
            )}
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/80 p-4 backdrop-blur-sm">
            {weather?.temperature !== null && weather?.temperature !== undefined ? (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-4xl leading-none" aria-hidden="true">
                      {weatherIcon(kind)}
                    </span>
                    <div>
                      <div className="flex items-baseline gap-2">
                        <span className="font-serif-cn text-3xl font-bold text-[var(--accent)]">
                          {Math.round(weather.temperature)}°C
                        </span>
                        <span className="text-base font-medium">{weather.description}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">
                        {weather.feelsLike !== null ? `体感 ${Math.round(weather.feelsLike)}°` : ""}
                        {weather.low !== null && weather.high !== null
                          ? ` · 今日 ${Math.round(weather.low)}° ~ ${Math.round(weather.high)}°`
                          : ""}
                        {weather.precipitationChance !== null ? ` · 降水 ${weather.precipitationChance}%` : ""}
                        {weather.wind ? ` · ${weather.wind}` : ""}
                      </p>
                    </div>
                  </div>
                </div>
                {weather.forecast.length > 1 && (
                  <div className="mt-3 grid grid-cols-5 gap-1.5 border-t border-[var(--border)] pt-3 text-center text-xs">
                    {weather.forecast.slice(0, 5).map((f, idx) => (
                      <div key={f.date ?? idx} className="rounded-lg bg-[var(--surface-alt)]/70 px-1 py-1.5">
                        <div className="text-[11px] text-[var(--dim)]">{f.date ? f.date.slice(5) : "—"}</div>
                        <div className="my-0.5 text-sm">{weatherIcon(classifyWeather(f.summary ?? "晴"))}</div>
                        <div className="font-medium tabular-nums">
                          {f.low !== null && f.high !== null ? `${Math.round(f.low)}°/${Math.round(f.high)}°` : "—"}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="py-4 text-center text-sm text-[var(--dim)]">
                {weatherPending
                  ? "正在获取实时天气与特效…"
                  : data.city
                    ? weather?.error || "天气暂不可用，稍后自动重试"
                    : "点击左侧「立即设置城市」即可查看实时天气特效与 5 日预报"}
              </div>
            )}
          </div>
        </div>

        {mustWatch.length > 0 && (
          <div className="relative z-[1] mt-5 border-t border-[var(--border)] pt-4">
            <p className="text-xs font-semibold tracking-wider text-[var(--amber)]">今日必看</p>
            <ol className="mt-2 divide-y divide-[var(--border)] text-sm">
              {mustWatch.map(({ id, tag, title, summary, url, targetTab }) => {
                const href = safeHref(url);
                const go = () => targetTab && onNavigate(targetTab);
                return (
                  <li key={id} className="flex items-start gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <span className="mr-2 inline-block rounded bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold text-[var(--amber)]">{tag}</span>
                      {href && URL.canParse(href) ? (
                        <a href={href} target="_blank" rel="noreferrer" className="font-semibold hover:underline">{title}</a>
                      ) : (
                        <button type="button" className="text-left font-semibold hover:underline" onClick={go}>{title}</button>
                      )}
                      <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--dim)]">{summary}</p>
                    </div>
                    {targetTab && (
                      <button type="button" className="shrink-0 text-xs text-[var(--accent)] hover:underline" onClick={go}>
                        去栏目 →
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </section>

      {/* Compact Today's Todo Card */}
      <section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-serif-cn text-base font-bold">今日待办</h3>
            <p className="text-xs text-[var(--dim)]">
              当前未完成 {activeTodos.length} 项 · 回车速记，勾选即完成
            </p>
          </div>
          <button
            type="button"
            className="text-xs font-medium text-[var(--accent)] hover:underline"
            onClick={() => onNavigate("todos")}
          >
            打开完整待办 →
          </button>
        </div>

        <form
          className="mt-3 flex gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!quickTodo.trim()) return;
            addTodoMut.mutate(quickTodo.trim());
          }}
        >
          <input
            type="text"
            maxLength={200}
            className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm"
            value={quickTodo}
            onChange={(e) => setQuickTodo(e.target.value)}
            placeholder="快速记一条今日待办，按回车添加…"
          />
          <button
            type="submit"
            disabled={addTodoMut.isPending || !quickTodo.trim()}
            className="shrink-0 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            + 添加
          </button>
        </form>

        {activeTodos.length > 0 ? (
          <ul className="mt-3 divide-y divide-[var(--border)] text-sm">
            {activeTodos.slice(0, 6).map((t) => {
              const overdue = !!t.dueDate && t.dueDate < today;
              return (
                <li key={t.id} className="flex items-center gap-2.5 py-2">
                  <input
                    type="checkbox"
                    aria-label={`完成 ${t.title}`}
                    checked={false}
                    onChange={() => toggleTodoMut.mutate({ id: t.id, done: true })}
                    className="h-4 w-4 shrink-0 accent-[var(--accent)]"
                  />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  <span className="shrink-0 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--dim)]">
                    {t.category}
                  </span>
                  {t.priority === "high" && (
                    <span className="shrink-0 text-[11px] font-medium text-[var(--red)]">高优</span>
                  )}
                  {t.dueDate && (
                    <span className={`shrink-0 text-[11px] ${overdue ? "font-medium text-[var(--red)]" : "text-[var(--dim)]"}`}>
                      {overdue ? "已逾期" : t.dueDate === today ? "今天" : t.dueDate.slice(5)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-[var(--dim)]">今天还没有待办事项，直接在上方输入一条开始吧。</p>
        )}
      </section>
    </div>
  );
}
