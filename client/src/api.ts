import type { Actions } from "../../server/src/actions";
import type { z } from "zod";
type Client<T> = {
  [K in keyof T]: T[K] extends { request: infer I; response: infer O }
    ? (args: z.input<I>) => Promise<z.output<O>>
    : never;
};
export type ApiRequest<T, K extends keyof T> = T[K] extends (args: infer A) => unknown ? A : never;
export type ApiResponse<T, K extends keyof T> = T[K] extends (...args: never[]) => Promise<infer R>
  ? R
  : never;

function createActionClient<T>(): Client<T> {
  return new Proxy({} as Client<T>, {
    get: (_, action) => async (args: unknown) => {
      const res = await fetch("/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, args }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw Error(data?.error || `请求失败 (${res.status})`);
      if (data === null) throw Error("服务返回格式异常");
      return data;
    },
  });
}
export const api = createActionClient<typeof Actions>();
