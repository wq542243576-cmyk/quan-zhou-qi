import { get, put } from "../db";
import { getXianyuValueSchedule, periodWindow, startRefresh, startXianyuValueSweep } from "../actions";
import { settings } from "./llm";

export function tick(now = new Date()) {
  const local = now.toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);

  // 1. Scheduled period intelligence refresh
  if (settings().enableScheduler) {
    const period =
      time === "08:00"
        ? "daily"
        : time === "08:30" && new Date(date).getUTCDay() === 1
          ? "weekly"
          : time === "09:00" && local.slice(8, 10) === "01"
            ? "monthly"
            : null;
    if (period) {
      const key = "scheduled:" + period,
        value = periodWindow(period).key;
      if (get(key) !== value) {
        put(key, value);
        startRefresh(period);
      }
    }
  }

  // 2. Scheduled cross-platform Xianyu high-value bargain sweep (independent of filter search)
  const xySched = getXianyuValueSchedule();
  if (xySched.enabled && xySched.slots.includes(time)) {
    const slotKey = `${date} ${time}`;
    if (get("scheduled:xianyu_value") !== slotKey) {
      put("scheduled:xianyu_value", slotKey);
      startXianyuValueSweep();
    }
  }
}
