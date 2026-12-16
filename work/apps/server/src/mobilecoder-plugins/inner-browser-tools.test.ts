import { expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import InnerBrowser from "./inner-browser-tools.js";
import { invalidateUiBridgeCache } from "./ui-control-bridge.js";

async function fixture() {
  const get = mock(async (): Promise<{ data?: unknown }> => ({ data: { id: "task-a" } }));
  const send = mock(async (_path: string, _body: Record<string, unknown>, _timeout: number, _signal: AbortSignal): Promise<unknown> => ({ ok: true }));
  const context = { sessionID: "task-a", agent: "build", abort: new AbortController().signal, ask: mock(async (_input: { permission: string }) => {}) };
  const plugin = await InnerBrowser({ client: { session: { get } } }, send);
  return { get, send, context, tools: plugin.tool };
}
type ToolName = keyof Awaited<ReturnType<typeof InnerBrowser>>["tool"];
const operations: [ToolName, unknown, string, string?][] = [
  ["browser_navigate", { request: { operation: "open", url: "example.com" } }, "browser_open_url"],
  ["browser_navigate", { request: { operation: "close" } }, "browser_close"],
  ["browser_navigate", { request: { operation: "list_tabs" } }, "browser_list_tabs"],
  ["browser_navigate", { request: { operation: "close_tab", tabId: 123 } }, "browser_close", "/inner-browser/tools/execute"],
  ["browser_inspect", { request: { operation: "snapshot" } }, "browser_snapshot"],
  ["browser_inspect", { request: { operation: "screenshot" } }, "browser_screenshot"],
  ["browser_inspect", { request: { operation: "scroll", x: 0, y: 0, deltaY: -20 } }, "browser_scroll"],
  ["browser_interact", { request: { operation: "click", uid: 1 } }, "browser_click"],
  ["browser_interact", { request: { operation: "fill", uid: 1, value: "中文\n第二行" } }, "browser_fill"],
  ["browser_run_script", { expression: "Promise.resolve(document.title)" }, "browser_eval"],
];

test("插件初始化返回 Promise，兼容引擎直接调用 catch 的加载方式", async () => {
  const get = mock(async () => { throw new Error("初始化不应读取会话"); });
  const pending = InnerBrowser({ client: { session: { get } } });
  expect(pending).toBeInstanceOf(Promise);
  const plugin = await pending.catch(error => { throw error; });
  expect(Object.keys(plugin.tool)).toEqual(["browser_navigate", "browser_inspect", "browser_interact", "browser_run_script"]);
  expect(get).not.toHaveBeenCalled();
});

test("四个插件工具覆盖十项网页操作，分派保留可信任务、超时、取消和工具权限键", async () => {
  const { tools, send, get, context } = await fixture();
  expect(Object.keys(tools)).toEqual(["browser_navigate", "browser_inspect", "browser_interact", "browser_run_script"]);
  for (const [name, args, permission, path] of operations) {
    const result = await tools[name].execute(args, context);
    expect(context.ask.mock.calls.at(-1)?.[0].permission).toBe(permission);
    const call = send.mock.calls.at(-1);
    expect(call?.slice(2)).toEqual([25_000, context.abort]);
    expect(JSON.parse(result)).toEqual({ ok: true });
    if (path === "/inner-browser/tools/execute") {
      expect(call?.slice(0, 2)).toEqual([path, { sourceSessionId: "task-a", tool: "browser_close_tab", args: { tabId: 123 } }]);
    } else if (permission === "browser_open_url") {
      expect(call?.slice(0, 2)).toEqual(["/inner-browser/open-url", { sourceSessionId: "task-a", url: "https://example.com/", sameTab: undefined }]);
    } else if (permission === "browser_close") {
      expect(call?.slice(0, 2)).toEqual(["/inner-browser/close", { sourceSessionId: "task-a" }]);
    } else {
      expect(call?.[0]).toBe("/inner-browser/tools/execute");
      expect(call?.[1]).toMatchObject({ sourceSessionId: "task-a", tool: permission });
      expect(call?.[1].args).not.toHaveProperty("operation");
    }
  }
  expect(get).toHaveBeenCalledTimes(7);
  expect(get).toHaveBeenLastCalledWith({ sessionID: "task-a" }, { signal: context.abort, throwOnError: true });
  await tools.browser_navigate.execute({ request: { operation: "open" } }, context);
  expect(send.mock.calls.at(-1)?.[1]).toEqual({ sourceSessionId: "task-a", url: "https://www.baidu.com/", sameTab: undefined });
  get.mockResolvedValue({ data: { id: "task-b" } });
  await tools.browser_navigate.execute({ request: { operation: "close" } }, { ...context, sessionID: "task-b" });
  expect(send.mock.calls.at(-1)?.[1]).toEqual({ sourceSessionId: "task-b" });
});

test("原操作的拒绝权限逐项生效，拒绝后不调用浏览器桥", async () => {
  for (const [name, args, permission] of operations) {
    const { tools, context, send } = await fixture();
    context.ask.mockImplementation(async ({ permission: actual }) => {
      expect(actual).toBe(permission);
      throw new Error("denied");
    });
    await expect(tools[name].execute(args, context)).rejects.toThrow("denied");
    expect(send).not.toHaveBeenCalled();
  }
});

test("共享导航参数保留网址裁剪、默认网址和当前页签选择", async () => {
  const { tools, send, context } = await fixture();
  for (const url of [undefined, "", "   ", "  example.com  "]) {
    for (const sameTab of [undefined, false, true]) {
      await tools.browser_navigate.execute({ request: { operation: "open", url, sameTab } }, context);
      expect(send.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        "/inner-browser/open-url",
        { sourceSessionId: "task-a", url: url?.trim() ? "https://example.com/" : "https://www.baidu.com/", sameTab },
      ]);
    }
  }
});

test("规划和远程只读禁止七项写操作，滚动不能借页面视图工具绕过", async () => {
  for (const [name, args, permission] of operations) {
    const { tools, context, send, get } = await fixture();
    const readOnly = ["browser_snapshot", "browser_screenshot", "browser_list_tabs"].includes(permission);
    get.mockResolvedValue({ data: { id: "task-a", remoteProfileLock: "readonly" } });
    for (const agent of ["plan", "explore", "build"]) {
      if (readOnly) {
        await tools[name].execute(args, { ...context, agent });
      } else {
        await expect(tools[name].execute(args, { ...context, agent })).rejects.toThrow(/只允许读取浏览器页面|不允许修改浏览器页面/);
      }
    }
    expect(send).toHaveBeenCalledTimes(readOnly ? 3 : 0);
    if (readOnly) expect(get).not.toHaveBeenCalled();
  }
});

test("会话读取失败、缺失任务、取消或参数错误时不调用桥，也不重试", async () => {
  const { tools, context, send, get } = await fixture();
  for (const tool of Object.values(tools)) expect(JSON.parse(await tool.execute({}))).toMatchObject({ errorCode: "inner_browser_session_required" });
  const invalid: [ToolName, unknown][] = [
    ["browser_interact", { request: { operation: "click", uid: 1, x: 0, y: 0 } }],
    ["browser_interact", { request: { operation: "click", x: 0 } }],
    ["browser_navigate", { request: { operation: "close", sourceSessionId: "other" } }],
    ["browser_navigate", { request: { operation: "close", url: "https://example.com" } }],
    ["browser_navigate", { request: { operation: "list_tabs", sourceSessionId: "other" } }],
    ["browser_navigate", { request: { operation: "list_tabs", tabId: 123 } }],
    ...[undefined, 0, -1, 1.5, "123", Number.MAX_SAFE_INTEGER + 1].map((tabId): [ToolName, unknown] =>
      ["browser_navigate", { request: { operation: "close_tab", tabId } }]),
    ["browser_navigate", { request: { operation: "close_tab", tabId: 123, sourceSessionId: "other" } }],
    ["browser_navigate", { request: { operation: "close_tab", tabId: 123, url: "https://example.com" } }],
    ["browser_navigate", { request: { operation: "open", url: 123 } }],
    ["browser_navigate", { request: { operation: "open", sourceSessionId: "other" } }],
    ...["true", null, 0].map((sameTab): [ToolName, unknown] =>
      ["browser_navigate", { request: { operation: "open", sameTab } }]),
    ["browser_navigate", { request: { operation: "systems", forceRefresh: "false" } }],
    ["browser_navigate", { request: { operation: "systems", sourceSessionId: "other" } }],
    ["browser_navigate", { request: { operation: "open", url: "file:///secret" } }],
    ["browser_inspect", { request: { operation: "close" } }], ["browser_run_script", { expression: "" }],
  ];
  for (const [name, args] of invalid) await expect(tools[name].execute(args, context)).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(tools.browser_run_script.execute({ expression: "1" }, { ...context, abort: controller.signal })).rejects.toThrow();
  get.mockRejectedValue(new Error("unavailable"));
  await expect(tools.browser_run_script.execute({ expression: "1" }, context)).rejects.toThrow("unavailable");
  expect(get).toHaveBeenCalledTimes(1);
  for (const data of [undefined, {}, { id: "other" }, { id: "task-a", remoteProfileLock: "unknown" }]) {
    get.mockResolvedValue({ data });
    await expect(tools.browser_run_script.execute({ expression: "1" }, context)).rejects.toThrow();
  }
  expect(send).not.toHaveBeenCalled();
});

test("插件参数保留点击互斥、截图空参数和滚动默认值，描述不泄漏旧工具名称", async () => {
  const { tools } = await fixture();
  expect(tools.browser_navigate.description).toContain("内置浏览器");
  const navigationDescription = JSON.stringify(z.toJSONSchema(z.object(tools.browser_navigate.args)));
  expect(navigationDescription).toContain("使用 list_tabs 返回的 tabId");
  expect(navigationDescription).toContain("将其他工具返回的 target_id 转为整数");
  expect(tools.browser_navigate.description).toContain("网页标题");
  expect(navigationDescription).toContain("true 在当前页签打开；false 或省略时新建页签");
  expect(tools.browser_inspect.description).toContain("snapshot 获取结构和 uid");
  expect(tools.browser_inspect.description).toContain("截图（范围自动确定）");
  expect(tools.browser_interact.description).toContain("uid 与坐标不能混用");
  expect(tools.browser_run_script.description).toContain("普通点击、填写用 browser_interact");
  const element = z.object(tools.browser_interact.args);
  expect(element.safeParse({ request: { operation: "click", x: 0, y: 0 } }).success).toBe(true);
  expect(element.safeParse({ request: { operation: "click", uid: 1, x: 0, y: 0 } }).success).toBe(false);
  const view = z.object(tools.browser_inspect.args);
  expect(view.safeParse({ request: { operation: "screenshot" } }).success).toBe(true);
  for (const include_chrome of [true, false]) {
    expect(view.safeParse({ request: { operation: "screenshot", include_chrome } }).success).toBe(false);
  }
  expect(view.parse({ request: { operation: "scroll", x: 0, y: 0, deltaY: 1 } })).toMatchObject({ request: { deltaX: 0 } });
  for (const tool of Object.values(tools)) {
    expect(z.toJSONSchema(z.object(tool.args)).type).toBe("object");
    expect(tool.description.length).toBeLessThan(100);
    expect(JSON.stringify(z.toJSONSchema(z.object(tool.args)))).not.toMatch(/browser_snapshot|browser_click/);
  }
});

test("每项工具说明的 JSON 示例符合真实参数并能通过现有桥调用", async () => {
  const { tools, context, send } = await fixture();
  for (const tool of Object.values(tools)) {
    const example: unknown = JSON.parse(tool.description.split("示例：")[1]);
    expect(z.object(tool.args).safeParse(example).success).toBe(true);
    expect(JSON.parse(await tool.execute(example, context))).toEqual({ ok: true });
  }
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls[0]?.slice(0, 2)).toEqual(["/inner-browser/open-url", { sourceSessionId: "task-a", url: "https://12306.cn/", sameTab: undefined }]);
});

test("截图范围和强制后台参数在请求权限和调用桥之前被拒绝", async () => {
  const { tools, context, send, get } = await fixture();
  for (const args of [{ include_chrome: true }, { include_chrome: false }, { background: true }, { force_background: true }]) {
    await expect(tools.browser_inspect.execute({ request: { operation: "screenshot", ...args } }, context)).rejects.toThrow();
  }
  expect(context.ask).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test("模型工具不注册单点登录系统列表，也不接受系统列表操作或刷新参数", async () => {
  const { tools, send, get, context } = await fixture();
  for (const tool of Object.values(tools)) {
    expect(tool.description).not.toContain("单点登录");
    expect(JSON.stringify(z.toJSONSchema(z.object(tool.args)))).not.toMatch(/systems|forceRefresh/);
  }
  for (const request of [
    { operation: "systems" },
    { operation: "systems", forceRefresh: true },
    { operation: "open", forceRefresh: true },
  ]) {
    await expect(tools.browser_navigate.execute({ request }, context)).rejects.toThrow();
  }
  expect(context.ask).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

test("真实插件通过 Bearer 桥传递任务，执行中的取消中止请求且不重试", async () => {
  const parent = resolve(import.meta.dir, "../../../../outputs/inner-browser-plugin-tests");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "bridge-"));
  const calls: unknown[] = [];
  let arrived = () => {};
  let finish = (_response: Response) => {};
  const received = new Promise<void>(resolve => { arrived = resolve; });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    calls.push({ authorization: request.headers.get("authorization"), body: await request.json() });
    arrived();
    return new Promise<Response>(resolve => { finish = resolve; });
  } });
  const previous = process.env.MOBILEWORK_UI_CONTROL_DISCOVERY;
  const discovery = join(root, "discovery.json");
  await writeFile(discovery, JSON.stringify({ baseUrl: server.url.origin, token: "fixture-token" }));
  process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = discovery;
  invalidateUiBridgeCache();
  try {
    const { get, context } = await fixture();
    const plugin = await InnerBrowser({ client: { session: { get } } });
    const controller = new AbortController();
    const pending = plugin.tool.browser_run_script.execute({ expression: "1" }, { ...context, abort: controller.signal });
    await received;
    controller.abort();
    expect(JSON.parse(await pending)).toMatchObject({ ok: false });
    expect(calls).toEqual([{ authorization: "Bearer fixture-token", body: { sourceSessionId: "task-a", tool: "browser_eval", args: { expression: "1" } } }]);
  } finally {
    finish(Response.json({ ok: true }));
    await server.stop(true);
    if (previous === undefined) delete process.env.MOBILEWORK_UI_CONTROL_DISCOVERY;
    else process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = previous;
    invalidateUiBridgeCache();
    await rm(root, { recursive: true, force: true });
  }
});
