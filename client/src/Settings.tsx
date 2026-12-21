import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { CityInlineForm, useCityPending } from "./WeatherWidget";

export function Settings({ close, saved }: { close: () => void; saved: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => {
      if (el?.open) el.close();
    };
  }, []);
  const { data, error } = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings({}), gcTime: 0 });
  const cityPending = useCityPending();
  const save = useMutation({
    mutationKey: ["setCity", "settings"],
    mutationFn: (f: FormData) =>
      api.saveSettings({
        baseUrl: String(f.get("baseUrl")),
        model: String(f.get("model")),
        apiKey: String(f.get("apiKey")),
        clearApiKey: f.has("clear"),
        enableScheduler: f.has("scheduler"),
      }),
    onSuccess: () => {
      saved();
      close();
    },
  });
  return (
    <dialog ref={ref} onCancel={close} aria-label="设置">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold">设置</h2>
        <button aria-label="关闭" onClick={close}>
          ✕
        </button>
      </div>
      {error?.message}
      {data && (
        <div className="mt-4 text-sm">
          天气地区
          <CityInlineForm currentCity={data.city} onSaved={saved} />
        </div>
      )}
      {data && (
        <form
          className="grid gap-3 mt-4 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (cityPending) return;
            save.mutate(new FormData(e.currentTarget));
          }}
        >
          <h3 className="font-bold mt-2">AI 服务 · 可选</h3>
          <label>
            OpenAI 兼容 Base URL
            <input name="baseUrl" type="url" required defaultValue={data.baseUrl} />
          </label>
          <label>
            API Key
            <input
              name="apiKey"
              autoComplete="new-password"
              type="password"
              placeholder={data.apiKeyHint ? data.apiKeyHint + " · 留空保留" : "留空使用本地解析"}
            />
          </label>
          {data.hasApiKey && (
            <label>
              <input name="clear" type="checkbox" /> 清除密钥
            </label>
          )}
          <label>
            模型
            <input name="model" required maxLength={200} defaultValue={data.model} />
          </label>
          <label>
            <input name="scheduler" type="checkbox" defaultChecked={data.enableScheduler} />{" "}
            定时自动刷新（上海时间）
          </label>
          <p className="text-xs text-[var(--dim)]">每日 08:00 · 周一 08:30 · 每月 1 日 09:00</p>
          <p>
            外部写入使用 POST /api/actions，JSON 包含 action 和 args。闲鱼批次调用
            saveXianyuListings，商品数组放入 args.listings。
          </p>
          <p role="alert">{save.error?.message}</p>
          <button className="primary" disabled={cityPending}>
            保存设置
          </button>
        </form>
      )}
    </dialog>
  );
}

export function ImportBatch({ saved }: { saved: () => void }) {
  const [raw, setRaw] = useState("");
  const upload = useMutation({
    mutationFn: async () => {
      const value = JSON.parse(raw);
      const batch = value?.args ?? value;
      const listings = Array.isArray(batch) ? batch : batch?.listings;
      if (!Array.isArray(listings)) throw Error("请提供商品数组或含 listings 的对象");
      return api.saveXianyuListings({ listings, note: batch.note ?? "手动导入" });
    },
    onSuccess: () => {
      setRaw("");
      saved();
    },
  });
  return (
    <details className="mb-4 rounded-xl bg-[var(--surface)] border border-[var(--border)] p-4 text-sm">
      <summary>导入闲鱼 JSON 批次</summary>
      <p>单次最多提交 30 条（保留前 30 条），每条需要 title 和 url。成功导入将替换当前批次，空数组保留原数据。</p>
      <textarea
        className="w-full my-3 border border-[var(--border)] rounded-lg p-3"
        rows={4}
        placeholder='[{"title":"商品名","url":"https://…","price":100}]'
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
      />
      <button className="primary" disabled={!raw.trim() || upload.isPending} onClick={() => upload.mutate()}>
        导入批次
      </button>
      <span role="status">
        {" "}
        {upload.error?.message ??
          (upload.data?.preserved
            ? "已保留原批次"
            : upload.data
              ? "已导入 " + upload.data.count + " 条"
              : "")}
      </span>
    </details>
  );
}
