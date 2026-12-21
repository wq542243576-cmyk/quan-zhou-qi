import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "./schema";

if (existsSync(".env")) process.loadEnvFile();
const file = process.env.DB_PATH || resolve(process.cwd(), "data/app.db");
mkdirSync(dirname(file), { recursive: true });
const conn = new DatabaseSync(file);
conn.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
for (const migration of ["0002_dashboard_schema", "0003_add_xianyu_tables"]) {
  const sql = readFileSync("drizzle/" + migration + ".sql", "utf8");
  for (const statement of sql.split("--> statement-breakpoint")) {
    if (/^CREATE /i.test(statement.trim())) {
      conn.exec(statement.replace(/CREATE (TABLE|UNIQUE INDEX)/i, "CREATE $1 IF NOT EXISTS"));
    }
  }
}

export const db = drizzle(
  async (sql, params, method) => {
    const stmt = conn.prepare(sql);
    if (method === "run") {
      stmt.run(...params);
      return { rows: [] };
    }
    stmt.setReturnArrays(true);
    const rows = stmt.all(...params) as unknown as unknown[][];
    return { rows: (method === "get" ? rows[0] : rows) as unknown[] };
  },
  { schema },
);

export function get(key: string) {
  return conn.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value as string | undefined;
}
export function put(key: string, value: string) {
  conn
    .prepare("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(key, value);
}
