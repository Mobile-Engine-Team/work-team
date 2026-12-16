import type { z } from "zod";

type Tool<Shape extends z.ZodRawShape = Record<string, z.ZodType>> = {
  schema: z.ZodObject<Shape>;
};

export const INNER_BROWSER_TOOLS_PATH: string;
export const INNER_BROWSER_OPERATION_TIMEOUT_MS: number;
export const INNER_BROWSER_REQUEST_TIMEOUT_MS: number;
export const INNER_BROWSER_TOOLS: Readonly<{
  browser_open_url: Tool<{ url: z.ZodOptional<z.ZodString>; sameTab: z.ZodOptional<z.ZodBoolean> }>;
  browser_close: Tool<{}>;
  browser_list_tabs: Tool<{}>;
  browser_close_tab: Tool<{ tabId: z.ZodNumber }>;
  browser_sso_list_systems: Tool<{ forceRefresh: z.ZodOptional<z.ZodBoolean> }>;
  browser_snapshot: Tool;
  browser_click: Tool;
  browser_fill: Tool;
  browser_eval: Tool;
  browser_screenshot: Tool<{}>;
  browser_scroll: Tool;
}>;
