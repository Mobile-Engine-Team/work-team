import { z } from "zod";
import { INNER_BROWSER_REQUEST_TIMEOUT_MS, INNER_BROWSER_TOOLS, INNER_BROWSER_TOOLS_PATH } from "@openwork/types/inner-browser-tools";
import { uiBridgeRequest } from "./ui-control-bridge.js";

type BridgeRequest = (path: string, body: Record<string, unknown>, timeoutMs: number, signal: AbortSignal) => Promise<unknown>;
type BrowserPluginInput = {
  client: { session: { get(params: { sessionID: string }, options: { signal: AbortSignal; throwOnError: true }): Promise<{ data?: unknown }> } };
};
type BrowserContext = {
  sessionID: string;
  agent: string;
  abort: AbortSignal;
  ask(input: { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> }): Promise<void>;
};

const openSchema = INNER_BROWSER_TOOLS.browser_open_url.schema.safeExtend({ operation: z.literal("open") });
const navigationSchema = z.object({ request: z.discriminatedUnion("operation", [
  openSchema,
  INNER_BROWSER_TOOLS.browser_close.schema.safeExtend({ operation: z.literal("close") }),
  INNER_BROWSER_TOOLS.browser_list_tabs.schema.safeExtend({ operation: z.literal("list_tabs") }),
  INNER_BROWSER_TOOLS.browser_close_tab.schema.safeExtend({ operation: z.literal("close_tab") }),
]) }).strict();
const viewSchema = z.object({ request: z.discriminatedUnion("operation", [
  INNER_BROWSER_TOOLS.browser_snapshot.schema.safeExtend({ operation: z.literal("snapshot") }),
  INNER_BROWSER_TOOLS.browser_screenshot.schema.safeExtend({ operation: z.literal("screenshot") }),
  INNER_BROWSER_TOOLS.browser_scroll.schema.safeExtend({ operation: z.literal("scroll") }),
]) }).strict();
const elementSchema = z.object({ request: z.discriminatedUnion("operation", [
  INNER_BROWSER_TOOLS.browser_click.schema.safeExtend({ operation: z.literal("click") }),
  INNER_BROWSER_TOOLS.browser_fill.schema.safeExtend({ operation: z.literal("fill") }),
]) }).strict();

function createInnerBrowserTools(request: BridgeRequest, client: BrowserPluginInput["client"]) {
  async function call(name: string, path: string, body: Record<string, unknown>, context: BrowserContext, readOnly = false) {
    if (!readOnly) {
      if (context.agent === "plan" || context.agent === "explore") throw new Error("当前模式不允许修改浏览器页面。");
      const result = await client.session.get({ sessionID: context.sessionID }, { signal: context.abort, throwOnError: true });
      const session = z.object({ id: z.literal(context.sessionID), remoteProfileLock: z.enum(["readonly", "standard"]).optional() }).parse(result.data);
      if (session.remoteProfileLock === "readonly") throw new Error("当前会话只允许读取浏览器页面。");
    }
    await context.ask({ permission: name, patterns: ["*"], always: ["*"], metadata: {} });
    return request(path, body, INNER_BROWSER_REQUEST_TIMEOUT_MS, context.abort);
  }
  function define<Schema extends z.ZodObject>(schema: Schema, description: string,
    execute: (args: z.output<Schema>, context: BrowserContext) => Promise<unknown>) {
    return {
      description,
      args: schema.shape,
      async execute(raw: unknown, context?: BrowserContext) {
        if (!context?.sessionID.trim()) return JSON.stringify({ ok: false, errorCode: "inner_browser_session_required", error: "浏览器操作需要当前任务。" });
        context.abort.throwIfAborted();
        return JSON.stringify(await execute(schema.parse(raw), context));
      },
    };
  }
  return {
    browser_navigate: define(navigationSchema, '内置浏览器：close 关浏览器，close_tab 关页签，list_tabs 查网页标题。示例：{"request":{"operation":"open","url":"12306.cn"}}',
      async ({ request: input }, context) => {
        const { operation } = input;
        if (operation === "close") return call("browser_close", "/inner-browser/close", { sourceSessionId: context.sessionID }, context);
        if (operation === "list_tabs" || operation === "close_tab") {
          const { operation: _, ...args } = input;
          return call(operation === "list_tabs" ? "browser_list_tabs" : "browser_close", INNER_BROWSER_TOOLS_PATH,
            { sourceSessionId: context.sessionID, tool: `browser_${operation}`, args }, context, operation === "list_tabs");
        }
        const raw = openSchema.parse(input).url || "https://www.baidu.com";
        const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Unsupported browser URL protocol: ${url.protocol}`);
        return call("browser_open_url", "/inner-browser/open-url",
          { sourceSessionId: context.sessionID, url: url.href, sameTab: input.sameTab }, context);
      }),
    browser_inspect: define(viewSchema, '内置网页查看：snapshot 获取结构和 uid，screenshot 截图（范围自动确定），scroll 滚动。示例：{"request":{"operation":"snapshot"}}',
      ({ request: input }, context) => {
        const { operation, ...args } = input;
        return call(`browser_${operation}`, INNER_BROWSER_TOOLS_PATH,
          { sourceSessionId: context.sessionID, tool: `browser_${operation}`, args }, context, operation !== "scroll");
      }),
    browser_interact: define(elementSchema, '内置网页：click 点击最新 uid 或视口 CSS 坐标，fill 清空并填写；uid 与坐标不能混用。示例：{"request":{"operation":"click","uid":12}}',
      ({ request: input }, context) => {
        const { operation, ...args } = input;
        return call(`browser_${operation}`, INNER_BROWSER_TOOLS_PATH,
          { sourceSessionId: context.sessionID, tool: `browser_${operation}`, args }, context);
      }),
    browser_run_script: define(INNER_BROWSER_TOOLS.browser_eval.schema, '内置网页 JavaScript，等待 Promise 并返回结果，可修改页面；普通点击、填写用 browser_interact。示例：{"expression":"document.title"}',
      (args, context) => call("browser_eval", INNER_BROWSER_TOOLS_PATH, { sourceSessionId: context.sessionID, tool: "browser_eval", args }, context)),
  };
}

export default async function InnerBrowser({ client }: BrowserPluginInput,
  request: BridgeRequest = (path, body, timeoutMs, signal) =>
    uiBridgeRequest(path, { method: "POST", body, timeoutMs, signal })) {
  return { tool: createInnerBrowserTools(request, client) };
}
