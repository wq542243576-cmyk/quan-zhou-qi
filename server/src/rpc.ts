import { z } from "zod";
import { db } from "./db";
z.config(z.locales.zhCN());
export { z };
export const ctx = { db: () => db };
export type Ctx = typeof ctx;
type Action<I extends z.ZodType, O extends z.ZodType> = {
  description: string;
  request: I;
  response: O;
  handler(ctx: Ctx, args: z.output<I>): Promise<z.output<O>>;
};
export type ActionsModule = Record<string, Action<z.ZodType, z.ZodType>>;
export function defineAction<I extends z.ZodType, O extends z.ZodType>(action: Action<I, O>) {
  return action;
}
