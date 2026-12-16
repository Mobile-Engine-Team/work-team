import { z } from "zod";

export const INNER_BROWSER_TOOLS_PATH = "/inner-browser/tools/execute";
export const INNER_BROWSER_OPERATION_TIMEOUT_MS = 20_000;
export const INNER_BROWSER_REQUEST_TIMEOUT_MS = 25_000;

const uid = z.number().int().positive();

export const INNER_BROWSER_TOOLS = Object.freeze({
  browser_open_url: {
    schema: z.object({
      url: z.string().trim().optional(),
      sameTab: z.boolean().optional().describe('true 在当前页签打开；false 或省略时新建页签。'),
    }).strict(),
  },
  browser_close: {
    schema: z.object({}).strict(),
  },
  browser_list_tabs: {
    schema: z.object({}).strict(),
  },
  browser_close_tab: {
    schema: z.object({ tabId: z.number().int().positive()
      .describe('使用 list_tabs 返回的 tabId；也可将其他工具返回的 target_id 转为整数。') }).strict(),
  },
  browser_sso_list_systems: {
    schema: z.object({ forceRefresh: z.boolean().optional() }).strict(),
  },
  browser_snapshot: {
    schema: z.object({}).strict(),
  },
  browser_click: {
    schema: z.object({
      uid: uid.optional(),
      x: z.number().finite().nonnegative().optional(),
      y: z.number().finite().nonnegative().optional(),
    }).strict().refine(
      ({ uid, x, y }) => uid !== undefined
        ? x === undefined && y === undefined
        : x !== undefined && y !== undefined,
      { message: "仅允许传入 uid，或同时传入 x、y，不能混用。" },
    ),
  },
  browser_fill: {
    schema: z.object({ uid, value: z.string() }).strict(),
  },
  browser_eval: {
    schema: z.object({ expression: z.string().min(1) }).strict(),
  },
  browser_screenshot: {
    schema: z.object({}).strict(),
  },
  browser_scroll: {
    schema: z.object({
      x: z.number().finite().nonnegative(),
      y: z.number().finite().nonnegative(),
      deltaY: z.number().finite(),
      deltaX: z.number().finite().default(0),
    }).strict(),
  },
});
