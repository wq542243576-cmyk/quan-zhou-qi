import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { Actions } from "./actions";
import { ctx, type ActionsModule } from "./rpc";
import { tick } from "./services/scheduler";

const actions: ActionsModule = Actions;
const root = resolve("client/dist");
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
createServer(async (req, res) => {
  function json(status: number, value: unknown) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
  }
  try {
    const path = new URL(req.url || "/", "http://localhost").pathname;
    if (req.method === "GET" && path === "/api/health") return json(200, { ok: true, time: new Date() });
    if (req.method === "POST" && path === "/api/actions") {
      if (!req.headers["content-type"]?.toLowerCase().startsWith("application/json"))
        return json(400, { error: "需要 JSON 请求" });
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2000000) return json(413, { error: "请求过大" });
      }
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return json(400, { error: "JSON 格式错误" });
      }
      if (typeof input?.action !== "string" || !Object.hasOwn(actions, input.action))
        return json(404, { error: "未知动作" });
      const action = actions[input.action]!;
      const args = action.request.safeParse(input.args === undefined ? {} : input.args);
      if (!args.success)
        return json(400, {
          error: "参数错误 " + args.error.issues.map((i) => i.path.join(".") + " " + i.message).join("，"),
        });
      return json(200, action.response.parse(await action.handler(ctx, args.data)));
    }
    if (req.method !== "GET" || /^\/api(\/|$)/.test(path)) return json(404, { error: "路径不存在" });
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(path);
    } catch {
      return json(400, { error: "路径编码无效" });
    }
    let file = resolve(root, "." + decodedPath);
    if (!file.startsWith(root + sep) || !(await stat(file).catch(() => null))?.isFile())
      file = resolve(root, "index.html");
    const data = await readFile(file).catch(() => null);
    if (!data) return json(404, { error: "尚未构建前端" });
    res.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
    res.end(data);
  } catch (e) {
    json(500, { error: e instanceof Error ? e.message : "执行失败" });
  }
}).listen(Number(process.env.PORT || 3000), () => {
  tick();
  setInterval(tick, 60000).unref();
});
