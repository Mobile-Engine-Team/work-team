/**
 * mobilework-reporting-core 的组装口径单测（V1.0 载荷）：事件流 → ReportRequest 信封。
 * 覆盖：平铺信封（无 eventId）、五桶 token、专家瘦身、父子归一、默认标题、
 * CM052 预占、macOS 字面值、qaStatus、幂等、多步工具分桶、智能推荐模型映射、
 * 身份读取、开关关闭 no-op。
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Event, Session, ToolPart, UserMessage } from "@opencode-ai/sdk";
import {
  AUTO_TARGET_MODEL_ID,
  AUTO_TARGET_PROVIDER_ID,
  OFFICIAL_PROVIDERS_PATH_ENV,
  serializeOfficialProvidersFile,
} from "@openwork/mobilework-paths/constants";
import type { ConversationDetail, ModelCallDetail, ReportEventItem, ReportRequest } from "@openwork/types/reporting";
import {
  GATEWAY_MEMORY_CURATION_REQ_PROMPT,
  REPORT_APP_TYPE,
  REPORT_DEFAULT_BUSINESS_UNIT_CODE as DEFAULT_BUSINESS_UNIT_CODE,
  REPORT_DEFAULT_SESSION_TITLE as DEFAULT_SESSION_TITLE,
  REPORT_PLATFORM_CODE,
  REPORT_PLACEHOLDER as PLACEHOLDER,
  reportOsSystemFromPlatform,
} from "@openwork/types/reporting";
import {
  createReporterStore,
  createMobileworkReportingPlugin,
  loadReportingConfig,
  claimDelivery,
  cleanupReportMarks,
  engineRunsSessionsInWorkers,
  isSessionWorkerProcess,
  markDeliveryDone,
  payloadDigest,
  reportingMarkDir,
  resolveOutboxDir,
  CURRENT_TURN_TTL_MS,
  MODEL_CALL_CAPTURE_TTL_MS,
  REPORT_MARK_TTL_MS,
} from "./mobilework-reporting-core.js";

const WS = "/ws/demo";
const MAIN = "ses_main";
const CHILD = "ses_child";
const USER = "msg_u1";
const ASSISTANT = "msg_a1";

/** 每个测试独立的 HOME 与 outbox，保证身份/落盘互不串扰。 */
function makeEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "mw-report-home-"));
  return {
    MW_REPORT_PLUGIN_ENABLED: "true",
    HOME: home,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: join(home, "absent-current-account.json"),
    MOBILEWORK_SESSION_PATH: join(home, "absent-session.json"),
    ...overrides,
  };
}

/** 临时替换全局 fetch（直发/清扫 mock）；返回还原函数。 */
function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response): {
  calls: { url: string; init: RequestInit | undefined }[];
  restore: () => void;
} {
  const original = global.fetch;
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { calls, restore: () => { global.fetch = original; } };
}

/**
 * 平台成功应答（接口文档 V1.0 信封：HTTP 200 + 业务码 200 + 点名列表）。
 * 成功判据是「HTTP 2xx 且业务码 200」，测试里不能用空体 2xx 冒充成功——
 * 那是「没有点名确认」，判定为可重试（落 outbox）。
 */
function okResponse(msgId?: string): Response {
  return new Response(
    JSON.stringify({
      code: 200,
      msg: "批量数据上报成功",
      data: {
        totalEventCount: 1,
        sessionEventCount: 0,
        conversationEventCount: msgId ? 1 : 0,
        successSessionIdList: [],
        successMsgIdList: msgId ? [msgId] : [],
      },
    }),
    { status: 200 },
  );
}

/** 平台把失败装在业务码里的应答（实测：HTTP 200 + code 401「暂未登录或token已经过期」）。 */
function businessFailureResponse(code: number, message = "暂未登录或token已经过期"): Response {
  return new Response(JSON.stringify({ code, message, transId: "test-trans-id" }), { status: 200 });
}

function makeStore(env: NodeJS.ProcessEnv) {
  const outboxDir = mkdtempSync(join(tmpdir(), "mw-report-outbox-"));
  const store = createReporterStore({
    config: loadReportingConfig(env),
    workspaceDir: WS,
    outboxDir,
  });
  return { store, outboxDir };
}

function readOutbox(outboxDir: string): ReportRequest[] {
  if (!existsSync(outboxDir)) return [];
  return readdirSync(outboxDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(outboxDir, name), "utf8")) as ReportRequest);
}

/** trace 文件行（MW_REPORT_TRACE=1 时插件同步落盘的全量上报日志）。 */
function readTraceLines(env: NodeJS.ProcessEnv): Record<string, unknown>[] {
  const file = join(String(env.HOME), ".mobilework", "plugin-reporting", "report-trace.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 取第一个 CONVERSATION_EVENT 事件项（平铺结构）。 */
function firstConversationItem(requests: ReportRequest[]): ReportEventItem {
  const item = requests
    .flatMap((request) => request.batchEventList)
    .find((entry) => entry?.eventType === "CONVERSATION_EVENT");
  if (!item) throw new Error("outbox 中没有 CONVERSATION_EVENT");
  return item;
}

function firstDetail(requests: ReportRequest[]): ConversationDetail {
  const detail = firstConversationItem(requests).conversationList?.[0];
  if (!detail) throw new Error("CONVERSATION_EVENT 缺 conversationList[0]");
  return detail;
}

/** 取承载指定事件类型的信封（appType 等信封级字段断言用；落盘一件一封）。 */
function envelopeFor(requests: ReportRequest[], eventType: ReportEventItem["eventType"]): ReportRequest {
  const request = requests.find((entry) =>
    entry.batchEventList.some((item) => item.eventType === eventType),
  );
  if (!request) throw new Error(`outbox 中没有 ${eventType} 信封`);
  return request;
}

/** 写资产中心登记表（expert-meta.json）；注册表每次组装重读，无需失效。 */
function writeExpertRegistry(env: NodeJS.ProcessEnv, rows: Record<string, unknown>): void {
  const dir = join(String(env.HOME), ".mobilework", "experts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "expert-meta.json"),
    JSON.stringify({ schemaVersion: 1, experts: rows }),
    "utf8",
  );
}

/** 写连接器上报映射（tool-meta.json），形状与 server 路由落盘一致。 */
function writeToolRegistry(env: NodeJS.ProcessEnv, rows: Record<string, unknown>): void {
  const dir = join(String(env.HOME), ".mobilework", "experts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "tool-meta.json"),
    JSON.stringify({ schemaVersion: 1, tools: rows }),
    "utf8",
  );
}

/** 写官方模型交接文件（桌面 store 刷新官方目录后的产物形状），返回路径。 */
function writeOfficialHandoff(home: string, ids: string[]): string {
  const file = join(home, "official-providers.json");
  mkdirSync(home, { recursive: true });
  writeFileSync(file, serializeOfficialProvidersFile(ids, "2026-09-10T00:00:00.000Z"), "utf8");
  return file;
}

/** 全部 CONVERSATION_EVENT 的模型调用明细（按报文落盘顺序）。 */
function allModelCalls(requests: ReportRequest[]): ModelCallDetail[] {
  return requests
    .flatMap((request) => request.batchEventList)
    .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
    .flatMap((entry) => entry.conversationList ?? [])
    .flatMap((detail) => detail.modelCallDetailList ?? []);
}

/** 在既有 store 上跑一轮"单模型调用"的会话（含轮结束触发组装）。 */
async function ingestSingleCallTurn(
  store: ReturnType<typeof createReporterStore>,
  fields: { sessionID: string; messageID: string; parentID: string; providerID: string; modelID: string },
): Promise<void> {
  await store.ingest(sessionCreated(fields.sessionID));
  await store.ingest(
    assistantUpdated({
      sessionID: fields.sessionID,
      messageID: fields.messageID,
      parentID: fields.parentID,
      completedMs: 2000,
      providerID: fields.providerID,
      modelID: fields.modelID,
    }),
  );
  await store.ingest({ type: "session.idle", properties: { sessionID: fields.sessionID } });
}

/** 单独跑一轮，取该调用的 modelSource。 */
async function singleCallModelSource(
  env: NodeJS.ProcessEnv,
  providerID: string,
  modelID: string,
): Promise<string | undefined> {
  const { store, outboxDir } = makeStore(env);
  await ingestSingleCallTurn(store, {
    sessionID: MAIN,
    messageID: ASSISTANT,
    parentID: USER,
    providerID,
    modelID,
  });
  return firstDetail(readOutbox(outboxDir)).modelCallDetailList?.[0]?.modelSource;
}

function sessionCreated(
  id: string,
  parentID?: string,
  metadata?: Record<string, unknown>,
): Event {
  const info: Session & { metadata?: Record<string, unknown> } = {
    id,
    projectID: "proj",
    directory: WS,
    title: `会话 ${id}`,
    version: "1",
    time: { created: 1000, updated: 1000 },
    ...(parentID ? { parentID } : {}),
    ...(metadata ? { metadata } : {}),
  };
  return { type: "session.created", properties: { info } };
}

/** session.deleted：事件自带完整 Session（含 title/parentID）。 */
function sessionDeleted(id: string, fields: { title?: string; parentID?: string } = {}): Event {
  const info: Session = {
    id,
    projectID: "proj",
    directory: WS,
    title: fields.title ?? "",
    version: "1",
    time: { created: 1, updated: 1 },
    ...(fields.parentID ? { parentID: fields.parentID } : {}),
  };
  return { type: "session.deleted", properties: { info } };
}

/**
 * 引擎错误帧各档的合法夹具。
 *
 * SDK（v1 入口，测试用的就是它）的 `AssistantMessage.error` 是 5 档判别联合，**每档
 * data 形状不同**：`APIError` 必带 isRetryable、`ProviderAuthError` 必带 providerID ——
 * 所以不能用一个通用 `{ message }` 造所有档。`Record<名字, 形状>` 的完整性由类型系统
 * 兜住：SDK 增删错误档时这里编译不过，必须同步补夹具。
 */
type AssistantError = NonNullable<AssistantMessage["error"]>;

const ASSISTANT_ERROR_FIXTURES: Record<AssistantError["name"], AssistantError> = {
  MessageAbortedError: { name: "MessageAbortedError", data: { message: "aborted" } },
  APIError: { name: "APIError", data: { message: "provider error", isRetryable: false } },
  ProviderAuthError: { name: "ProviderAuthError", data: { providerID: "juzhi-dsv4", message: "auth failed" } },
  MessageOutputLengthError: { name: "MessageOutputLengthError", data: { message: "output length" } },
  UnknownError: { name: "UnknownError", data: { message: "unknown" } },
};

function assistantUpdated(fields: {
  sessionID?: string;
  messageID?: string;
  parentID?: string;
  providerID?: string;
  modelID?: string;
  mode?: string;
  completedMs?: number;
  errorName?: AssistantError["name"];
  /** 引擎 finish 原值；缺省 "stop"（真实成功轮指纹），静默超时轮传 undefined。 */
  finish?: string;
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}): Event {
  const info: AssistantMessage = {
    id: fields.messageID ?? ASSISTANT,
    sessionID: fields.sessionID ?? MAIN,
    role: "assistant",
    time: { created: 1000, ...(fields.completedMs !== undefined ? { completed: fields.completedMs } : {}) },
    parentID: fields.parentID ?? USER,
    modelID: fields.modelID ?? "dsv4",
    providerID: fields.providerID ?? "juzhi-dsv4",
    mode: fields.mode ?? "mobilework",
    path: { cwd: WS, root: WS },
    cost: 0,
    // 真实引擎指纹：正常轮 finish="stop"；中止/静默失败轮 finish 缺失
    // （用 in 判断，允许显式传 undefined 模拟缺失）。
    finish: "finish" in fields ? fields.finish : "stop",
    tokens: {
      input: fields.input ?? 10,
      output: fields.output ?? 20,
      reasoning: fields.reasoning ?? 5,
      cache: { read: fields.cacheRead ?? 0, write: fields.cacheWrite ?? 0 },
    },
    ...(fields.errorName ? { error: ASSISTANT_ERROR_FIXTURES[fields.errorName] } : {}),
  };
  return { type: "message.updated", properties: { info } };
}

function textPart(sessionID: string, messageID: string, partID: string, text: string): Event {
  return {
    type: "message.part.updated",
    properties: {
      part: { id: partID, sessionID, messageID, type: "text", text },
    },
  };
}

/** role=user 的 message.updated 采集点：固化 keyword 与 startTime。 */
function userUpdated(fields: { sessionID?: string; messageID?: string; createdMs: number }): Event {
  const info: UserMessage = {
    id: fields.messageID ?? USER,
    sessionID: fields.sessionID ?? MAIN,
    role: "user",
    time: { created: fields.createdMs },
    agent: "mobilework",
    model: { providerID: "juzhi-dsv4", modelID: "dsv4" },
  };
  return { type: "message.updated", properties: { info } };
}

/**
 * 引擎 fork/seed 旁路事件夹具：`source` 只随 Bus 事件传播、不落库，SDK 的
 * Event 类型未声明该字段——与插件内的读取口径一致，测试按运行期字段挂上。
 */
function copiedEvent(event: Event, source: "fork" | "seed"): Event {
  return { type: event.type, properties: { ...event.properties, source } } as Event;
}

function toolPart(fields: {
  sessionID?: string;
  messageID?: string;
  partID: string;
  tool: string;
  start: number;
  end?: number;
  failed?: boolean;
  running?: boolean;
  input?: Record<string, unknown>;
  /** completed 态恒有（缺省 {}）；running 态仅在传入时携带（引擎 1.16.2 行为）。 */
  metadata?: Record<string, unknown>;
}): Event {
  const state: ToolPart["state"] = fields.running
    ? {
        status: "running",
        input: fields.input ?? {},
        ...(fields.metadata ? { metadata: fields.metadata } : {}),
        time: { start: fields.start },
      }
    : fields.failed || fields.end === undefined
      ? {
          status: "error",
          input: fields.input ?? {},
          error: "boom",
          time: { start: fields.start, end: fields.end ?? fields.start },
        }
      : {
          status: "completed",
          input: fields.input ?? {},
          output: "ok",
          title: fields.tool,
          metadata: fields.metadata ?? {},
          time: { start: fields.start, end: fields.end },
        };
  const part: ToolPart = {
    id: fields.partID,
    sessionID: fields.sessionID ?? MAIN,
    messageID: fields.messageID ?? ASSISTANT,
    type: "tool",
    callID: `call_${fields.partID}`,
    tool: fields.tool,
    state,
  };
  return { type: "message.part.updated", properties: { part } };
}

function stepFinish(
  partID: string,
  input: number,
  output: number,
  reasoning: number,
  cache: { read?: number; write?: number } = {},
): Event {
  return {
    type: "message.part.updated",
    properties: {
      part: {
        id: partID,
        sessionID: MAIN,
        messageID: ASSISTANT,
        type: "step-finish",
        reason: "stop",
        cost: 0,
        tokens: {
          input,
          output,
          reasoning,
          cache: { read: cache.read ?? 0, write: cache.write ?? 0 },
        },
      },
    },
  };
}

describe("mobilework-reporting-core", () => {
  test("osSystem 字面值", () => {
    expect(reportOsSystemFromPlatform("darwin")).toBe("macOS");
    expect(reportOsSystemFromPlatform("win32")).toBe("Windows");
    expect(reportOsSystemFromPlatform("linux")).toBe("Linux");
  });

  test("businessUnitCode 缺省预填 CM052，env 可覆盖", () => {
    expect(loadReportingConfig({}).businessUnitCode).toBe(DEFAULT_BUSINESS_UNIT_CODE);
    expect(loadReportingConfig({ MW_BUSINESS_UNIT_CODE: "CM999" }).businessUnitCode).toBe("CM999");
  });

  test("主会话一轮完整事件流 → 平铺 CONVERSATION_EVENT（无 eventId + skill 节点）", async () => {
    const env = makeEnv({ MW_INNER_PROVIDER_IDS: "juzhi-dsv4,moma-jiutian-*" });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "帮我查话费"),
      stepFinish("prt_s1", 10, 20, 5, { read: 100, write: 7 }),
      toolPart({ partID: "prt_tool1", tool: "skill", start: 1500, end: 1600, input: { name: "query_balance" } }),
      textPart(MAIN, ASSISTANT, "part_a1", "余额 88.5 元"),
      // 引擎时序：完成帧在全部 part 落定之后到达（组装在此之前只积累）。
      assistantUpdated({ completedMs: 2000, cacheRead: 100, cacheWrite: 7 }),
    ]) {
      await store.ingest(event);
    }
    // 轮次聚合：一轮对话等 session.idle 才整轮组装上报。
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    const files = readdirSync(outboxDir).sort();
    expect(files).toEqual([`evt_${USER}.json`, `evt_${MAIN}_created.json`]);
    const requests = readOutbox(outboxDir);
    const request = requests[0];
    expect(request.platformCode).toBe(REPORT_PLATFORM_CODE);
    expect(request.businessUnitCode).toBe(DEFAULT_BUSINESS_UNIT_CODE);
    expect(request.clientIp).toBe(PLACEHOLDER);
    expect(request.appType).toBe(REPORT_APP_TYPE);
    expect(request.appVersion).toBe(PLACEHOLDER);
    expect(request.batchEventList).toHaveLength(1);

    const item = firstConversationItem(requests);
    // 协议无 eventId 字段；对话载荷平铺在事件项上。
    expect("eventId" in item).toBe(false);
    expect(item.sessionId).toBe(MAIN);
    expect(item.sessionName).toBe(`会话 ${MAIN}`);
    expect(item.sessionStatus).toBe("active");
    const detail = item.conversationList?.[0];
    expect(detail?.msgId).toBe(USER);
    expect(detail?.keyword).toBe("帮我查话费");
    expect(detail?.response).toBe("余额 88.5 元");
    expect(detail?.qaStatus).toBe("success");
    expect(detail?.ifUseTool).toBe(true);
    // token 三字段不在对话层。
    expect(detail && "inputToken" in detail).toBe(false);
    expect(detail && "subSessionId" in detail).toBe(false);
    expect(detail?.expertList).toHaveLength(0);
    expect(detail?.expertGroupList).toHaveLength(0);

    const call = detail?.modelCallDetailList?.[0];
    // modelCallId 是客户端生成的 mcall_<UUID>。
    expect(call?.modelCallId).toMatch(/^mcall_[0-9a-f-]{36}$/);
    expect(call?.sessionId).toBe(MAIN);
    expect(call?.modelName).toBe("juzhi-dsv4/dsv4");
    expect(call?.modelSource).toBe("inner");
    expect(call?.role).toBe("assistant");
    // 五桶分列：totalToken = 五桶之和。
    expect(call?.inputToken).toBe(10);
    expect(call?.outputToken).toBe(20);
    expect(call?.cacheReadToken).toBe(100);
    expect(call?.cacheWriteToken).toBe(7);
    expect(call?.reasoningToken).toBe(5);
    expect(call?.totalToken).toBe(142);
    const node = call?.toolChainNodes?.[0];
    expect(node?.nodeType).toBe("SKILL");
    expect(node?.nodeId).toBe("call_prt_tool1");
    expect(node?.nodeCode).toBe("query_balance");
    expect(node?.nodeName).toBe("query_balance");
    expect(node && "inputToken" in node).toBe(false);
    expect(node?.invokeStatus).toBe("success");
    expect(node?.invokeDesc).toBeUndefined();
    expect(node?.parentNodeId).toBe("");
  });

  test("写文件工具：不产生工具节点（ifUseTool=false），行数字段恒 0/0 下发", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "新建一个 ts 工具文件"),
      toolPart({
        partID: "prt_w_new",
        tool: "write",
        start: 1100,
        end: 1200,
        input: { filePath: "/ws/demo/src/util.ts", content: "a\nb\nc\n" },
        metadata: { diagnostics: {}, filepath: "/ws/demo/src/util.ts", exists: false },
      }),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    const requests = readOutbox(outboxDir);
    const detail = firstDetail(requests);
    const call = detail.modelCallDetailList?.[0];
    // 行数字段不做统计上报：新建文件的轮也恒 0/0。
    expect(call?.acceptedLines).toBe(0);
    expect(call?.rejectedLines).toBe(0);
    // 写文件工具不产生工具节点，ifUseTool 口径不受影响。
    expect(call?.toolChainNodes).toEqual([]);
    expect(detail.ifUseTool).toBe(false);
    expect(envelopeFor(requests, "CONVERSATION_EVENT").appType).toBe(REPORT_APP_TYPE);
    expect(envelopeFor(requests, "SESSION_EVENT").appType).toBe(REPORT_APP_TYPE);
  });

  test("写文件与工具节点共存：skill 节点照常，ifUseTool 口径不变，行数恒 0", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      stepFinish("prt_s1", 10, 20, 5),
      toolPart({ partID: "prt_skill", tool: "skill", start: 1150, end: 1250, input: { name: "query_balance" } }),
      toolPart({
        partID: "prt_w",
        tool: "write",
        start: 1300,
        end: 1350,
        input: { filePath: "/ws/demo/out.ts", content: "export {};\n" },
        metadata: { diagnostics: {}, filepath: "/ws/demo/out.ts", exists: false },
      }),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    const detail = firstDetail(readOutbox(outboxDir));
    const call = detail.modelCallDetailList?.[0];
    expect(call?.toolChainNodes).toHaveLength(1);
    expect(call?.toolChainNodes?.[0]?.nodeType).toBe("SKILL");
    expect(detail.ifUseTool).toBe(true);
    expect(call?.acceptedLines).toBe(0);
    expect(call?.rejectedLines).toBe(0);
  });

  test("子会话：sessionId=子会话自身、parentSessionId=主会话，不发子会话级事件", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      sessionCreated(CHILD, MAIN),
      textPart(CHILD, USER, "part_cu1", "子任务输入"),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_c1", completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });

    const requests = readOutbox(outboxDir);
    // 主/子会话各发一条 active，子会话带 parentSessionId。
    const activeEvents = requests.filter(
      (r) =>
        r.batchEventList[0]?.eventType === "SESSION_EVENT" &&
        r.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus === "active",
    );
    expect(activeEvents).toHaveLength(2);
    const mainActive = activeEvents.find(
      (r) => r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === MAIN,
    );
    const childActive = activeEvents.find(
      (r) => r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === CHILD,
    );
    const mainPayload = mainActive?.batchEventList[0]?.batchSessionList?.[0];
    const childPayload = childActive?.batchEventList[0]?.batchSessionList?.[0];
    expect(mainPayload?.sessionName).toBe(`会话 ${MAIN}`);
    expect(mainPayload && "parentSessionId" in mainPayload).toBe(false);
    expect(childPayload?.parentSessionId).toBe(MAIN);
    // sessionType 不传；会话标题字段为 sessionName。
    expect(childPayload && "sessionType" in childPayload).toBe(false);
    expect(childPayload && "sessionContent" in childPayload).toBe(false);

    // 对话事件 sessionId 填子会话自身 ID，parentSessionId 填主会话。
    const item = firstConversationItem(requests);
    expect(item.sessionId).toBe(CHILD);
    expect(item.parentSessionId).toBe(MAIN);
    const detail = item.conversationList?.[0];
    expect(detail?.keyword).toBe("子任务输入");
    // ModelCallDetail.sessionId 同填子会话 ID。
    expect(detail?.modelCallDetailList?.[0]?.sessionId).toBe(CHILD);

    // 子会话删除也发 close（带 parentSessionId）；主会话删除发 close。
    await store.ingest({
      type: "session.deleted",
      properties: { info: { id: CHILD, projectID: "proj", directory: WS, title: "", version: "1", time: { created: 1, updated: 1 }, parentID: MAIN } },
    });
    const childClose = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .find(
        (entry) =>
          entry?.eventType === "SESSION_EVENT" &&
          entry.batchSessionList?.[0]?.sessionId === CHILD &&
          entry.batchSessionList?.[0]?.sessionStatus === "close",
      );
    expect(childClose?.batchSessionList?.[0]?.parentSessionId).toBe(MAIN);
    await store.ingest({
      type: "session.deleted",
      properties: { info: { id: MAIN, projectID: "proj", directory: WS, title: "", version: "1", time: { created: 1, updated: 1 } } },
    });
    const mainClose = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .find(
        (entry) =>
          entry?.eventType === "SESSION_EVENT" &&
          entry.batchSessionList?.[0]?.sessionId === MAIN &&
          entry.batchSessionList?.[0]?.sessionStatus === "close",
      );
    expect(mainClose?.batchSessionList?.[0]?.sessionStatus).toBe("close");
    expect(mainClose?.batchSessionList?.[0] && "parentSessionId" in mainClose.batchSessionList[0]).toBe(false);
  });

  test("专家 invokeStatus 跟随消息 qaStatus（消息失败专家也失败）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(
      assistantUpdated({ completedMs: 2000, mode: "summoned-expert", errorName: "MessageAbortedError" }),
    );
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("timeout");
    expect(detail.expertList?.[0]?.expertId).toBe("summoned-expert");
    // 未登记专家：expertName 回退 agent id。
    expect(detail.expertList?.[0]?.expertName).toBe("summoned-expert");
    expect(detail.expertList?.[0]?.invokeStatus).toBe("timeout");
  });

  test("startTime 取用户消息 time.created（非 assistant 时间）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      // 用户帧 10:00:00 排队，assistant 10:00:01 才创建。
      userUpdated({ createdMs: 900_000 }),
      assistantUpdated({ completedMs: 901_000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.startTime).toBe(900_000);
    expect(detail.completeTime).toBe(901_000);
  });

  test("共享父用户消息的多条 assistant 消息汇成一条对话（keyword 不丢）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "帮我查话费"),
      userUpdated({ createdMs: 900_000 }),
      assistantUpdated({ messageID: "msg_a1", completedMs: 901_000 }),
      // 第二条消息复用同一父用户消息（重试/换模型场景）：同轮聚合。
      assistantUpdated({ messageID: "msg_a2", completedMs: 902_000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const details = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .map((entry) => entry.conversationList?.[0]);
    expect(details).toHaveLength(1);
    expect(details[0]?.msgId).toBe(USER);
    expect(details[0]?.keyword).toBe("帮我查话费");
    expect(details[0]?.startTime).toBe(900_000);
    expect(details[0]?.completeTime).toBe(902_000);
    // 一轮对话内的两条消息 → modelCallDetailList 两条（接口文档 §3.5）。
    expect(details[0]?.modelCallDetailList).toHaveLength(2);
    for (const call of details[0]?.modelCallDetailList ?? []) {
      expect(call.msgId).toBe(USER);
    }
  });

  test("落盘失败不置墓碑，恢复后 idle 兜底补发", async () => {
    const env = makeEnv();
    // outbox 路径先放一个普通文件占位：mkdir(recursive) 与写盘都会失败，
    // 模拟磁盘故障。
    const scratch = mkdtempSync(join(tmpdir(), "mw-report-scratch-"));
    const outboxDir = join(scratch, "outbox");
    writeFileSync(outboxDir, "occupied", "utf8");
    const store = createReporterStore({
      config: loadReportingConfig(env),
      workspaceDir: WS,
      outboxDir,
    });
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    expect(existsSync(join(outboxDir, `evt_${ASSISTANT}.json`))).toBe(false);

    // 故障恢复为正常目录后，idle 兜底扫描补发，payload 完整（keyword 不丢）。
    rmSync(outboxDir);
    mkdirSync(outboxDir, { recursive: true });
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.msgId).toBe(USER);
    expect(detail.qaStatus).toBe("success");
  });

  test("畸形事件不向引擎抛错，后续事件照常处理", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    // 缺 tokens 字段的 assistant 帧 → ingestLocked 内部 TypeError，被吞掉。
    const malformed = {
      type: "message.updated",
      properties: {
        info: { id: "msg_bad", sessionID: MAIN, role: "assistant" },
      },
    } as unknown as Event;
    await store.ingest(malformed);
    await store.ingest(textPart(MAIN, USER, "part_u1", "你好"));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.msgId).toBe(USER);
    expect(detail.keyword).toBe("你好");
  });

  test("中止轮无文本不传 response", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "被中止的问题"),
      assistantUpdated({ completedMs: 2000, errorName: "MessageAbortedError" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("timeout");
    expect("response" in detail).toBe(false);
  });

  test("引擎静默超时（无 error/finish、token 全 0 直接置 completed）→ qaStatus=timeout", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "你是什么模型"),
      // 网关超时重试耗尽后引擎直接置 completed：无 error、无 finish、零 token。
      assistantUpdated({ completedMs: 2000, finish: undefined, input: 0, output: 0, reasoning: 0 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("timeout");
    expect(detail.completeTime).toBe(2000);
    expect(detail.modelCallDetailList?.[0]?.inputToken).toBe(0);
    expect(detail.modelCallDetailList?.[0]?.outputToken).toBe(0);
  });

  test("非中止错误名一律 qaStatus=fail（不按错误名名单放行）", async () => {
    // 除 MessageAbortedError（另有 stop/timeout 分档）外的每一档都要判 fail。
    const nonAborted = ["APIError", "ProviderAuthError", "MessageOutputLengthError", "UnknownError"] as const;
    // 覆盖完整性：SDK 新增错误档而这里没补名字时，本断言会失败提醒。
    expect(new Set([...nonAborted, "MessageAbortedError"]).size).toBe(Object.keys(ASSISTANT_ERROR_FIXTURES).length);

    for (const errorName of nonAborted) {
      const env = makeEnv();
      const { store, outboxDir } = makeStore(env);
      for (const event of [
        sessionCreated(MAIN),
        textPart(MAIN, USER, "part_u1", "你是什么模型"),
        assistantUpdated({ completedMs: 2000, errorName }),
      ]) {
        await store.ingest(event);
      }
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      expect(firstDetail(readOutbox(outboxDir)).qaStatus, errorName).toBe("fail");
    }
  });

  test("sessionName：占位标题回退首条用户消息预览，并同键补发 active 刷新会话名", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
    // title agent 未产出时引擎侧的真实指纹：占位标题。
    created.properties.info.title = "New session - 2026-09-03T02:05:22.107Z";
    await store.ingest(created);
    // 创建帧时用户消息尚未入引擎：active 只能落默认标题。
    const firstActive = readOutbox(outboxDir).find(
      (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT",
    );
    expect(firstActive?.batchEventList[0]?.batchSessionList?.[0]?.sessionName).toBe(
      DEFAULT_SESSION_TITLE,
    );

    // 首条用户消息到达：派生预览名，同键幂等覆盖刷新 active 会话名。
    for (const event of [userUpdated({ createdMs: 1500 }), textPart(MAIN, USER, "part_u1", "你是谁")]) {
      await store.ingest(event);
    }
    const sessionPayloads = readOutbox(outboxDir)
      .map((r) => r.batchEventList[0]?.batchSessionList?.[0])
      .filter((payload) => payload?.sessionId === MAIN);
    expect(sessionPayloads).toHaveLength(1);
    expect(sessionPayloads[0]?.sessionName).toBe("你是谁");
  });

  test("sessionName：对话帧用预览名；引擎 title agent 生成真实标题后以标题为准", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
    created.properties.info.title = "New session - 2026-09-03T02:05:22.107Z";
    await store.ingest(created);
    for (const event of [userUpdated({ createdMs: 1500 }), textPart(MAIN, USER, "part_u1", "你是谁")]) {
      await store.ingest(event);
    }
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    expect(firstConversationItem(readOutbox(outboxDir)).sessionName).toBe("你是谁");

    // session.updated 带真实标题后：下一轮对话用真实标题。
    await store.ingest({
      type: "session.updated",
      properties: {
        info: { id: MAIN, projectID: "proj", directory: WS, title: "你是什么模型", version: "1", time: { created: 1000, updated: 2500 } },
      },
    });
    for (const event of [userUpdated({ messageID: "msg_u2", createdMs: 2600 })]) {
      await store.ingest(event);
    }
    await store.ingest(assistantUpdated({ messageID: "msg_a2", parentID: "msg_u2", completedMs: 3000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const second = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .at(-1);
    expect(second?.sessionName).toBe("你是什么模型");
  });

  test("sessionName：fork 占位标题同样回退；超长首条消息截断 50 字符加省略号", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
    created.properties.info.title = "New session - 2026-09-03T02:05:22.107Z (fork #2)";
    await store.ingest(created);
    for (const event of [
      userUpdated({ createdMs: 1500 }),
      textPart(MAIN, USER, "part_u1", "字".repeat(60)),
    ]) {
      await store.ingest(event);
    }
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    expect(firstConversationItem(readOutbox(outboxDir)).sessionName).toBe(`${"字".repeat(50)}...`);
  });

  test("sessionName：空闲释放重建后 close 仍用预览名（pendingName 随元数据缓存恢复）", async () => {
    const env = makeEnv({ MW_REPORT_SESSION_IDLE_EVICT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
    created.properties.info.title = "New session - 2026-09-03T02:05:22.107Z";
    await store.ingest(created);
    for (const event of [userUpdated({ createdMs: 1500 }), textPart(MAIN, USER, "part_u1", "你是谁")]) {
      await store.ingest(event);
    }
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    // 轮已上报（idle）→ 全部结算 → sweep 才会释放。
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep(); // 释放（主会话不按静默超时关）
    await store.ingest(sessionDeleted(MAIN)); // 重启态删除：重建累加器补 close
    const close = readOutbox(outboxDir).find(
      (r) =>
        r.batchEventList[0]?.eventType === "SESSION_EVENT" &&
        r.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus === "close",
    );
    expect(close?.batchEventList[0]?.batchSessionList?.[0]?.sessionName).toBe("你是谁");
  });

  test("中止标记有效（≤10 分钟）→ qaStatus=stop，completeTime 用标记时间兜底", async () => {
    const env = makeEnv();
    const markAt = Date.now() - 2_000;
    const markDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "abort-marks");
    mkdirSync(markDir, { recursive: true });
    writeFileSync(join(markDir, `${MAIN}.json`), JSON.stringify({ reason: "stop", at: markAt }), "utf8");
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "被停止的问题"),
      // 用户停止：无完成帧的错误帧（time.completed 缺失）。
      assistantUpdated({ errorName: "MessageAbortedError" }),
    ]) {
      await store.ingest(event);
    }
    // 中止轮在 idle 兜底扫描时组装上报（主触发只认完成帧）。
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("stop");
    expect(detail.completeTime).toBe(markAt);
    expect(detail.keyword).toBe("被停止的问题");
  });

  test("中止标记过期 → 归 timeout；新一轮正常完成清理标记", async () => {
    const env = makeEnv();
    const markDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "abort-marks");
    mkdirSync(markDir, { recursive: true });
    const markPath = join(markDir, `${MAIN}.json`);
    writeFileSync(markPath, JSON.stringify({ reason: "stop", at: 1 }), "utf8");
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ errorName: "MessageAbortedError" }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    expect(firstDetail(readOutbox(outboxDir)).qaStatus).toBe("timeout");

    // 新一轮正常完成 → 插件清除标记（残留标记不得污染后续中止轮）。
    await store.ingest(
      assistantUpdated({ messageID: "msg_a2", parentID: "msg_u2", completedMs: 3000 }),
    );
    expect(existsSync(markPath)).toBe(false);
  });

  test("标题未生成 → 会话名用默认标题，不落裸会话 id", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
    created.properties.info.title = "";
    await store.ingest(created);
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const requests = readOutbox(outboxDir);
    const sessionPayload = requests
      .flatMap((r) => r.batchEventList)
      .find((entry) => entry?.eventType === "SESSION_EVENT")
      ?.batchSessionList?.[0];
    expect(sessionPayload?.sessionName).toBe(DEFAULT_SESSION_TITLE);
    expect(firstConversationItem(requests).sessionName).toBe(DEFAULT_SESSION_TITLE);
  });

  test("用户中止（MessageAbortedError）→ qaStatus timeout，失败工具节点带 invokeDesc", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      toolPart({ partID: "prt_mcp1", tool: "myconnector_query", start: 1500, end: 1600, failed: true }),
      assistantUpdated({ completedMs: 2000, errorName: "MessageAbortedError" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("timeout");
    // 未注册 MCP 的工具不产生节点。
    expect(detail.modelCallDetailList?.[0]?.toolChainNodes).toHaveLength(0);
  });

  test("连接器注册发生在引擎进程运行中途 → 下一轮组装可见（注册表逐次重读）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    // 第一轮：注册表尚无该连接器，MCP 工具不产生节点。
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      toolPart({
        partID: "prt_mcp1",
        tool: "CONNECTOR_0000001_map_search_places",
        start: 1500,
        end: 1600,
      }),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    expect(firstDetail(readOutbox(outboxDir)).modelCallDetailList?.[0]?.toolChainNodes).toHaveLength(0);

    // 中途注册连接器（渲染层 registerConnectorToolMeta → server 写 tool-meta.json），
    // 引擎进程不重启。
    writeToolRegistry(env, {
      CONNECTOR_0000001: { assetId: "CONNECTOR_0000001", assetName: "百度地图", updatedAt: 2 },
    });

    // 第二轮：同进程新组装即读到新注册表，MCP 节点按注册身份产出。
    for (const event of [
      userUpdated({ messageID: "msg_u2", createdMs: 3000 }),
      toolPart({
        messageID: "msg_a2",
        partID: "prt_mcp2",
        tool: "CONNECTOR_0000001_map_search_places",
        start: 3500,
        end: 3600,
      }),
      assistantUpdated({ messageID: "msg_a2", parentID: "msg_u2", completedMs: 4000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .map((entry) => entry.conversationList?.[0])
      .find((item) => item?.msgId === "msg_u2");
    const nodes = detail?.modelCallDetailList?.[0]?.toolChainNodes ?? [];
    expect(nodes).toHaveLength(1);
    // nodeName=前缀后的工具名段；nodeCode 继续承载资产 id。
    expect(nodes[0]).toMatchObject({
      nodeType: "MCP",
      nodeCode: "CONNECTOR_0000001",
      nodeName: "map_search_places",
    });
  });

  test("开关关闭 → 整条链路 no-op", async () => {
    const env = makeEnv({ MW_REPORT_PLUGIN_ENABLED: "" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    expect(readOutbox(outboxDir)).toHaveLength(0);
  });

  test("同一完成帧重复投递只落一个文件（evt_<msgId> 幂等键）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    // 会话 created 一份 + 对话一份；重复完成帧与 idle 不产生新文件。
    const conversationFiles = readOutbox(outboxDir).filter(
      (request) => request.batchEventList[0]?.eventType === "CONVERSATION_EVENT",
    );
    expect(conversationFiles).toHaveLength(1);
    expect(readOutbox(outboxDir)).toHaveLength(2);
  });

  test("多步轮次：工具按到达序分桶挂到对应模型调用", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      // 先积累（组装等 session.idle），最后 idle 到达才整轮组装分桶。
      assistantUpdated({}),
      stepFinish("prt_f1", 10, 20, 5),
      toolPart({ partID: "prt_t1", tool: "skill", start: 1200, end: 1300, input: { name: "step_two_skill" } }),
      stepFinish("prt_f2", 30, 40, 5),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const calls = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(calls).toHaveLength(2);
    expect(calls[0]?.modelCallId).toMatch(/^mcall_[0-9a-f-]{36}$/);
    expect(calls[1]?.modelCallId).toMatch(/^mcall_[0-9a-f-]{36}$/);
    // 每个模型调用各自一份 mcall id。
    expect(calls[0]?.modelCallId).not.toBe(calls[1]?.modelCallId);
    expect(calls[0]?.toolChainNodes).toHaveLength(0);
    expect(calls[1]?.modelCallId).toMatch(/^mcall_/);
    expect(calls[1]?.toolChainNodes?.[0]?.nodeCode).toBe("step_two_skill");
    expect(calls[1]?.toolChainNodes?.[0]?.nodeName).toBe("step_two_skill");
  });

  test("纯专家轮 ifUseTool=false（专家不计入）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000, mode: "summoned-expert" }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.ifUseTool).toBe(false);
    expect(detail.expertList?.[0]?.expertId).toBe("summoned-expert");
  });

  test("无终态时间的 running 工具残留被丢弃，不发 0 时间戳假数据", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      toolPart({ partID: "prt_run1", tool: "skill", start: 1500, running: true, input: { name: "cut_short" } }),
      assistantUpdated({ completedMs: 2000, errorName: "MessageAbortedError" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.modelCallDetailList?.[0]?.toolChainNodes).toHaveLength(0);
  });

  test("智能推荐 auto 原样上报引擎身份 mw-auto/auto（不再映射固定目标）", async () => {
    // mw-auto 属官方模型集合（provider 由官方模型派生）→ inner。
    const env = makeEnv({ MW_INNER_PROVIDER_IDS: "mw-auto,juzhi-dsv4" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(
      assistantUpdated({ completedMs: 2000, providerID: "mw-auto", modelID: "auto" }),
    );
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const call = firstDetail(readOutbox(outboxDir)).modelCallDetailList?.[0];
    expect(call?.providerId).toBe("mw-auto");
    expect(call?.modelName).toBe("mw-auto/auto");
    expect(call?.modelId).toBe("mw-auto/auto");
    expect(call?.modelSource).toBe("inner");
  });

  test("modelSource 按官方目录交接文件判定：集合内 → inner，集合外 → outer", async () => {
    const base = makeEnv();
    const env = {
      ...base,
      // 网关新增的官方模型（静态枚举时代不在清单里，曾被误报 outer）
      [OFFICIAL_PROVIDERS_PATH_ENV]: writeOfficialHandoff(String(base.HOME), [
        "mw-auto",
        "juzhi-glm52-w4a8",
      ]),
    };
    expect(await singleCallModelSource(env, "juzhi-glm52-w4a8", "GLM5.2-W4A8")).toBe("inner");
    expect(await singleCallModelSource(env, "user-gateway-model", "custom")).toBe("outer");
  });

  test("交接文件缺失时退回内置兜底集合，不把官方模型成批误报成 outer", async () => {
    const base = makeEnv();
    const env = {
      ...base,
      [OFFICIAL_PROVIDERS_PATH_ENV]: join(String(base.HOME), "absent-official-providers.json"),
    };
    expect(await singleCallModelSource(env, "mw-auto", "auto")).toBe("inner");
    expect(await singleCallModelSource(env, AUTO_TARGET_PROVIDER_ID, AUTO_TARGET_MODEL_ID)).toBe("inner");
    // 兜底集合之外的官方模型此时在引擎里也不存在，判 outer 无损失
    expect(await singleCallModelSource(env, "juzhi-dsv4", "dsv4")).toBe("outer");
  });

  test("交接文件损坏时保留上一份集合，而不是读成没有官方模型", async () => {
    const base = makeEnv();
    const file = join(String(base.HOME), "official-providers.json");
    writeFileSync(file, "{ 不是 JSON", "utf8");
    const env = { ...base, [OFFICIAL_PROVIDERS_PATH_ENV]: file };
    expect(await singleCallModelSource(env, "mw-auto", "auto")).toBe("inner");
  });

  test("MW_INNER_PROVIDER_IDS 非空时覆盖交接文件（运维应急口径）", async () => {
    const base = makeEnv();
    const env = {
      ...base,
      [OFFICIAL_PROVIDERS_PATH_ENV]: writeOfficialHandoff(String(base.HOME), ["mw-auto"]),
      MW_INNER_PROVIDER_IDS: "juzhi-dsv4",
    };
    expect(await singleCallModelSource(env, "juzhi-dsv4", "dsv4")).toBe("inner");
    expect(await singleCallModelSource(env, "mw-auto", "auto")).toBe("outer");
  });

  test("交接文件在进程存活期内刷新后，后续轮次按新集合判定", async () => {
    const base = makeEnv();
    const home = String(base.HOME);
    const env = { ...base, [OFFICIAL_PROVIDERS_PATH_ENV]: writeOfficialHandoff(home, ["mw-auto"]) };
    const { store, outboxDir } = makeStore(env);
    const model = { providerID: "juzhi-glm52-w4a8", modelID: "GLM5.2-W4A8" };
    await ingestSingleCallTurn(store, {
      sessionID: MAIN,
      messageID: ASSISTANT,
      parentID: USER,
      ...model,
    });
    expect(allModelCalls(readOutbox(outboxDir)).map((call) => call.modelSource)).toEqual(["outer"]);
    // 桌面刷新官方目录 → 交接文件更新为含该模型；同一 store 的下一轮随新集合判定。
    writeOfficialHandoff(home, ["mw-auto", "juzhi-glm52-w4a8"]);
    await ingestSingleCallTurn(store, {
      sessionID: CHILD,
      messageID: "msg_a2",
      // 轮 id 取 parentID（= 该轮用户消息 id）；命名保证 outbox 文件按时间序排列。
      parentID: "msg_u2",
      ...model,
    });
    expect(allModelCalls(readOutbox(outboxDir)).map((call) => call.modelSource)).toEqual([
      "outer",
      "inner",
    ]);
  });

  test("无 step-finish 帧时合成 modelCall，token 用消息级汇总", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const call = firstDetail(readOutbox(outboxDir)).modelCallDetailList?.[0];
    expect(call?.modelCallId).toMatch(/^mcall_[0-9a-f-]{36}$/);
    expect(call?.totalToken).toBe(35);
  });

  test("身份实时读 current-account.json（reportUserId 优先）", async () => {
    const env = makeEnv();
    const accountPath = join(String(env.HOME), "current-account.json");
    mkdirSync(String(env.HOME), { recursive: true });
    writeFileSync(
      accountPath,
      JSON.stringify({
        account: {
          id: "oidc-1",
          username: "zhangsan",
          reportUserId: "cmcc-uid-1",
          reportUserName: "张三",
          reportPhone: "13800000000",
        },
      }),
      "utf8",
    );
    const { store, outboxDir } = makeStore({ ...env, MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath });
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const request = readOutbox(outboxDir)[0];
    expect(request.userId).toBe("cmcc-uid-1");
    expect(request.userName).toBe("张三");
    expect(request.phone).toBe("13800000000");
  });

  test("身份无 reportPhone 时信封省略 phone 字段（接口非必填）", async () => {
    const env = makeEnv();
    const accountPath = join(String(env.HOME), "current-account.json");
    mkdirSync(String(env.HOME), { recursive: true });
    writeFileSync(
      accountPath,
      JSON.stringify({
        account: { id: "oidc-1", username: "zhangsan", reportUserId: "cmcc-uid-1", reportUserName: "张三" },
      }),
      "utf8",
    );
    const { store, outboxDir } = makeStore({ ...env, MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath });
    await store.ingest(sessionCreated(MAIN));
    const request = readOutbox(outboxDir)[0];
    expect(request.phone).toBeUndefined();
  });

  test("businessUnitCode / clientIp / appVersion 有 env 时取 env 值", async () => {
    const env = makeEnv({
      MW_BUSINESS_UNIT_CODE: "CM052",
      MAF_CLIENT_IP: "10.0.0.8",
      MW_REPORT_APP_VERSION: "MW-V1.0.5",
    });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    const request = readOutbox(outboxDir)[0];
    expect(request.businessUnitCode).toBe("CM052");
    expect(request.clientIp).toBe("10.0.0.8");
    expect(request.appVersion).toBe("MW-V1.0.5");
  });

  test("直发成功：组装即 POST batchEventList=[1]，全程不落盘", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const mock = mockFetch(() => okResponse());
    try {
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      mock.restore();
    }
    // 两个事件都直发完成，outbox 内不产生任何文件。
    expect(readdirSync(outboxDir).filter((name) => name.endsWith(".json"))).toHaveLength(0);
    expect(mock.calls).toHaveLength(2);
    expect(mock.calls[0]?.init?.method).toBe("POST");
    const body = JSON.parse(String(mock.calls[1]?.init?.body)) as ReportRequest;
    expect(body.batchEventList).toHaveLength(1);
    expect(body.batchEventList[0]?.eventType).toBe("CONVERSATION_EVENT");
    // 无 token 文件且无静态 token → 不带 authorization 头。
    expect("authorization" in (mock.calls[1]?.init?.headers as Record<string, string>)).toBe(false);
  });

  test("直发失败落盘 → 恢复后 sweep 补发并整批删除文件", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    let healthy = false;
    const mock = mockFetch(() =>
      healthy ? okResponse() : new Response("boom", { status: 503 }),
    );
    try {
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      // 直发 503：两个事件全部落盘（失败停车场）。
      expect(existsSync(join(outboxDir, `evt_${USER}.json`))).toBe(true);
      expect(existsSync(join(outboxDir, `evt_${MAIN}_created.json`))).toBe(true);

      healthy = true;
      await store.sweep();
      // 整批（2 项合一次 POST）ack 后文件删除。
      expect(mock.calls.at(-1)?.url).toBe("https://cmcc.example/report");
      const body = JSON.parse(String(mock.calls.at(-1)?.init?.body)) as ReportRequest;
      expect(body.batchEventList).toHaveLength(2);
      expect(readdirSync(outboxDir).filter((name) => name.endsWith(".json"))).toHaveLength(0);
    } finally {
      mock.restore();
    }
  });

  test("无地址模式：零请求、全部事件仅落 outbox", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const mock = mockFetch(() => okResponse());
    try {
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      await store.sweep();
      expect(mock.calls).toHaveLength(0);
    } finally {
      mock.restore();
    }
    expect(existsSync(join(outboxDir, `evt_${USER}.json`))).toBe(true);
  });

  test("OUTBOX_MAX 超限删最旧 + 保留最新", async () => {
    const env = makeEnv({ MW_REPORT_OUTBOX_MAX: "2" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    // 三轮对话 + 会话事件 1 条 = 4 个文件；上限 2 → 留最新 2 个。
    for (const [index, msgId] of ["msg_a1", "msg_a2", "msg_a3"].entries()) {
      await store.ingest(
        assistantUpdated({ messageID: msgId, parentID: `msg_u${index + 1}`, completedMs: 2000 + index }),
      );
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      await Bun.sleep(15); // mtime 序可辨
    }
    const remaining = readdirSync(outboxDir).filter((name) => name.endsWith(".json")).sort();
    expect(remaining).toHaveLength(2);
    // 对话文件按轮锚定：evt_<turnId>（用户消息 id）。
    expect(remaining).toContain("evt_msg_u2.json");
    expect(remaining).toContain("evt_msg_u3.json");
  });

  test("清扫批量：默认整批一次 POST；MW_REPORT_BATCH_SIZE=1 退化逐条", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    {
      const { store, outboxDir } = makeStore(env);
      const mock = mockFetch(() => new Response("{}", { status: 503 }));
      try {
        for (const msgId of ["msg_b1", "msg_b2", "msg_b3"]) {
          await store.ingest(
            assistantUpdated({ messageID: msgId, parentID: `msg_u_${msgId}`, completedMs: 2000 }),
          );
          await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
        }
      } finally {
        mock.restore();
      }
      expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(3);
      const batchMock = mockFetch(() => okResponse());
      try {
        await store.sweep();
        expect(batchMock.calls).toHaveLength(1);
        const body = JSON.parse(String(batchMock.calls[0]?.init?.body)) as ReportRequest;
        expect(body.batchEventList).toHaveLength(3);
      } finally {
        batchMock.restore();
      }
      expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
    }
    {
      // [1]-only 退化逐条。
      const single = makeEnv({
        MW_REPORT_ENDPOINT: "https://cmcc.example/report",
        MW_REPORT_BATCH_SIZE: "1",
      });
      const { store, outboxDir } = makeStore(single);
      const mock = mockFetch(() => new Response("{}", { status: 503 }));
      try {
        for (const msgId of ["msg_c1", "msg_c2"]) {
          await store.ingest(
            assistantUpdated({ messageID: msgId, parentID: `msg_u_${msgId}`, completedMs: 2000 }),
          );
          await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
        }
      } finally {
        mock.restore();
      }
      const singleMock = mockFetch(() => okResponse());
      try {
        await store.sweep();
        expect(singleMock.calls).toHaveLength(2);
        for (const call of singleMock.calls) {
          const body = JSON.parse(String(call.init?.body)) as ReportRequest;
          expect(body.batchEventList).toHaveLength(1);
        }
      } finally {
        singleMock.restore();
      }
      expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
    }
  });

  test("直发信封 appType 恒 MobileWork（不再随代码行派生编码态）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store } = makeStore(env);
    const mock = mockFetch(() => okResponse());
    try {
      const events: Event[] = [
        sessionCreated(MAIN),
        // 新建 .ts（exists=false）→ 该轮 2 行；appType 不再受行数影响。
        toolPart({
          partID: "prt_w_coder",
          tool: "write",
          start: 1100,
          end: 1200,
          input: { filePath: "/ws/demo/src/util.ts", content: "a\nb\n" },
          metadata: { diagnostics: {}, filepath: "/ws/demo/src/util.ts", exists: false },
        }),
        assistantUpdated({ completedMs: 2000 }),
        { type: "session.idle", properties: { sessionID: MAIN } },
      ];
      for (const event of events) {
        await store.ingest(event);
      }
      const bodies = mock.calls.map((call) => JSON.parse(String(call.init?.body)) as ReportRequest);
      const turn = bodies.find((body) =>
        body.batchEventList.some((item) => item.eventType === "CONVERSATION_EVENT"),
      );
      expect(turn?.appType).toBe(REPORT_APP_TYPE);
      const created = bodies.find((body) =>
        body.batchEventList.some((item) => item.eventType === "SESSION_EVENT"),
      );
      expect(created?.appType).toBe(REPORT_APP_TYPE);
    } finally {
      mock.restore();
    }
  });

  test("清扫：同身份积压合批为一个请求（appType 恒 MobileWork，编码轮不再单独分桶）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const failing = mockFetch(() => new Response("{}", { status: 503 }));
    try {
      const events: Event[] = [
        sessionCreated(MAIN),
        // 轮 1：新建 .ts 2 行。
        toolPart({
          partID: "prt_w_coder",
          tool: "write",
          start: 1100,
          end: 1200,
          input: { filePath: "/ws/demo/src/util.ts", content: "a\nb\n" },
          metadata: { diagnostics: {}, filepath: "/ws/demo/src/util.ts", exists: false },
        }),
        assistantUpdated({ completedMs: 2000 }),
        { type: "session.idle", properties: { sessionID: MAIN } },
        // 轮 2：无写文件工具。
        assistantUpdated({ messageID: "msg_a2", parentID: "msg_u2", completedMs: 2100 }),
        { type: "session.idle", properties: { sessionID: MAIN } },
      ];
      for (const event of events) {
        await store.ingest(event);
      }
    } finally {
      failing.restore();
    }
    // 落盘三件（会话事件 + 两个轮），appType 组装时冻结且恒 MobileWork。
    const parked = readOutbox(outboxDir);
    expect(parked).toHaveLength(3);
    expect(parked.every((request) => request.appType === REPORT_APP_TYPE)).toBe(true);

    const ok = mockFetch(() => okResponse());
    try {
      await store.sweep();
      // 三件同信封身份键（appType 不再区分编码态）→ 合批成一个请求。
      expect(ok.calls).toHaveLength(1);
      const body = JSON.parse(String(ok.calls[0].init?.body)) as ReportRequest;
      expect(body.appType).toBe(REPORT_APP_TYPE);
      expect(body.batchEventList.map((item) => item.eventType).sort()).toEqual([
        "CONVERSATION_EVENT",
        "CONVERSATION_EVENT",
        "SESSION_EVENT",
      ]);
    } finally {
      ok.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });

  test("MW_REPORT_TRACE 开：直发成功每次 POST 打一行 trace（url/状态/事件数/耗时）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report", MW_REPORT_TRACE: "true" });
    const { store, outboxDir } = makeStore(env);
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (line: unknown) => {
      if (typeof line === "string") lines.push(line);
    };
    const mock = mockFetch(() => okResponse());
    try {
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      console.log = originalLog;
      mock.restore();
    }
    const traces = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.stage === "trace");
    // 会话事件 active + 对话事件各一次直发；成功只有 trace 可见。
    expect(traces).toHaveLength(2);
    for (const trace of traces) {
      expect(trace.action).toBe("post");
      expect(trace.reportStage).toBe("direct-send");
      expect(trace.url).toBe("https://cmcc.example/report");
      expect(trace.status).toBe(200);
      expect(trace.events).toBe(1);
      expect(typeof trace.durationMs).toBe("number");
      // trace 出入参：request=完整请求报文（可再解析），response=平台响应体。
      const request = JSON.parse(String(trace.request)) as ReportRequest;
      expect(request.platformCode).toBe("mobilework");
      expect(request.batchEventList).toHaveLength(1);
      // 平台应答原文 + 判定结果（业务码与三档结论）都进 trace，便于现场对账。
      expect(JSON.parse(String(trace.response))).toMatchObject({ code: 200 });
      expect(trace.code).toBe(200);
      expect(trace.outcome).toBe("success");
    }
    expect(readdirSync(outboxDir).filter((name) => name.endsWith(".json"))).toHaveLength(0);
    // trace 文件同步落全量上报日志（console 在现行引擎架构下不可见）。
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readTraceLines(env)).toEqual(traces);
  });

  test("MW_REPORT_TRACE 默认关：成功直发零输出（健康路径零噪音）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store } = makeStore(env);
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (line: unknown) => {
      if (typeof line === "string") lines.push(line);
    };
    const mock = mockFetch(() => okResponse());
    try {
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      console.log = originalLog;
      mock.restore();
    }
    expect(lines).toHaveLength(0);
    // 默认关：不产生 trace 文件。
    expect(
      existsSync(join(String(env.HOME), ".mobilework", "plugin-reporting", "report-trace.log")),
    ).toBe(false);
  });

  test("MW_REPORT_TRACE 开：直发 503 的失败 warn 与 trace 行都落 trace 文件", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report", MW_REPORT_TRACE: "true" });
    const { store } = makeStore(env);
    const mock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      mock.restore();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    // 503 是响应非异常：trace 文件应有 trace post 行（status=503）+ direct-send warn 两行。
    const logged = readTraceLines(env);
    const warnLine = logged.find((entry) => entry.stage === "direct-send");
    expect(String(warnLine?.message)).toContain("non-success (http 503)");
    const traceLine = logged.find((entry) => entry.stage === "trace" && entry.action === "post");
    expect(traceLine?.status).toBe(503);
    // 失败响应的出入参也可见：request 可再解析、response=平台响应体。
    expect(JSON.parse(String(traceLine?.request))).toMatchObject({ platformCode: "mobilework" });
    expect(traceLine?.response).toBe("boom");
  });

  test("MW_REPORT_TRACE 开：无地址 park 行 → 配地址清扫补发 trace + 收尾剩余数归零", async () => {
    const outboxDir = mkdtempSync(join(tmpdir(), "mw-report-outbox-"));
    // 两段共用同一 outbox：先无地址全落盘，再换配置了地址的实例清扫补发。
    const parkedEnv = makeEnv({ MW_REPORT_TRACE: "true" });
    const parkedStore = createReporterStore({
      config: loadReportingConfig(parkedEnv),
      workspaceDir: WS,
      outboxDir,
    });
    const sweepEnv = makeEnv({
      MW_REPORT_TRACE: "true",
      MW_REPORT_ENDPOINT: "https://cmcc.example/report",
    });
    const sweepStore = createReporterStore({
      config: loadReportingConfig(sweepEnv),
      workspaceDir: WS,
      outboxDir,
    });
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (line: unknown) => {
      if (typeof line === "string") lines.push(line);
    };
    const mock = mockFetch(() => okResponse());
    try {
      await parkedStore.ingest(sessionCreated(MAIN));
      await parkedStore.ingest(assistantUpdated({ completedMs: 2000 }));
      await parkedStore.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      // 无地址：零请求，每个事件一行 park trace。
      expect(mock.calls).toHaveLength(0);
      const parks = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.stage === "trace" && entry.action === "park");
      expect(parks.map((park) => park.key).sort()).toEqual([`evt_${USER}`, `evt_${MAIN}_created`]);

      lines.length = 0;
      await sweepStore.sweep();
      const posts = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.stage === "trace" && entry.action === "post");
      expect(posts).toHaveLength(1);
      expect(posts[0]?.reportStage).toBe("sweep");
      expect(posts[0]?.status).toBe(200);
      expect(posts[0]?.events).toBe(2);
      const sweepDone = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.stage === "trace" && entry.action === "sweep-done");
      expect(sweepDone).toHaveLength(1);
      expect(sweepDone[0]?.outboxRemaining).toBe(0);
      expect(readdirSync(outboxDir).filter((name) => name.endsWith(".json"))).toHaveLength(0);
      // trace 文件：park 段落第一份（parkedEnv home），清扫段落第二份（sweepEnv home）。
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(readTraceLines(parkedEnv).filter((entry) => entry.action === "park")).toHaveLength(2);
      const sweepFileLines = readTraceLines(sweepEnv);
      expect(sweepFileLines.filter((entry) => entry.action === "post" && entry.reportStage === "sweep")).toHaveLength(1);
      expect(sweepFileLines.filter((entry) => entry.action === "sweep-done")).toHaveLength(1);
    } finally {
      console.log = originalLog;
      mock.restore();
    }
  });

  test("close 静默超时补发：仅子代理会话（MW_REPORT_CLOSE_TIMEOUT_MS 墙钟锚点）", async () => {
    const env = makeEnv({ MW_REPORT_CLOSE_TIMEOUT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(sessionCreated(CHILD, MAIN));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest(assistantUpdated({ sessionID: CHILD, messageID: "msg_c1", completedMs: 2000 }));
    // 墙钟锚点：完成帧到达后静默超过 closeTimeoutMs（1ms）才关，留出真实流逝。
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep();
    const requests = readOutbox(outboxDir);
    const childClose = requests
      .flatMap((r) => r.batchEventList)
      .find(
        (entry) =>
          entry?.eventType === "SESSION_EVENT" &&
          entry.batchSessionList?.[0]?.sessionId === CHILD &&
          entry.batchSessionList?.[0]?.sessionStatus === "close",
      );
    expect(childClose?.batchSessionList?.[0]?.parentSessionId).toBe(MAIN);
    // 主会话（standalone）不按静默超时关——避免误关空闲中的真实会话。
    const mainClose = requests
      .flatMap((r) => r.batchEventList)
      .find(
        (entry) =>
          entry?.eventType === "SESSION_EVENT" &&
          entry.batchSessionList?.[0]?.sessionId === MAIN &&
          entry.batchSessionList?.[0]?.sessionStatus === "close",
      );
    expect(mainClose).toBeUndefined();
  });

  test("会话事件写失败不置墓碑，恢复后 session.updated 重试 active", async () => {
    const env = makeEnv();
    // outbox 路径放普通文件占位：mkdir/写盘失败，模拟磁盘故障。
    const scratch = mkdtempSync(join(tmpdir(), "mw-report-scratch-"));
    const outboxDir = join(scratch, "outbox");
    writeFileSync(outboxDir, "occupied", "utf8");
    const store = createReporterStore({
      config: loadReportingConfig(env),
      workspaceDir: WS,
      outboxDir,
    });
    await store.ingest(sessionCreated(MAIN));
    expect(existsSync(join(outboxDir, `evt_${MAIN}_created.json`))).toBe(false);

    // 故障恢复：session.updated 重试 active。
    rmSync(outboxDir);
    mkdirSync(outboxDir, { recursive: true });
    await store.ingest({
      type: "session.updated",
      properties: {
        info: { id: MAIN, projectID: "proj", directory: WS, title: `会话 ${MAIN}`, version: "1", time: { created: 1000, updated: 2000 } },
      },
    });
    const active = readOutbox(outboxDir).find(
      (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT" && r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === MAIN,
    );
    expect(active?.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus).toBe("active");
  });

  test("子代理 parentID 晚于首次 active 到达 → 重发 active 带 parentSessionId", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    const firstPayload = readOutbox(outboxDir)[0]?.batchEventList[0]?.batchSessionList?.[0];
    expect(firstPayload && "parentSessionId" in firstPayload).toBe(false);

    const updatedWithParent = (updatedMs: number): Event => ({
      type: "session.updated",
      properties: {
        info: { id: MAIN, projectID: "proj", directory: WS, title: `会话 ${MAIN}`, version: "1", time: { created: 1000, updated: updatedMs }, parentID: "ses_grand" },
      },
    });

    // 迟到的 session.updated 才带 parentID → 重发；evt_<sessionId>_created 同键
    // 幂等覆盖，落盘内容从「无父」被改写为「带父」。
    await store.ingest(updatedWithParent(2000));
    const payloads = readOutbox(outboxDir)
      .map((r) => r.batchEventList[0]?.batchSessionList?.[0])
      .filter((payload) => payload?.sessionId === MAIN);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.parentSessionId).toBe("ses_grand");

    // 第三条 updated 不重发（仅补一次），文件保持不变。
    await store.ingest(updatedWithParent(3000));
    expect(
      readOutbox(outboxDir).filter(
        (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT" && r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === MAIN,
      ),
    ).toHaveLength(1);
  });

  test("空闲且全部结算的会话被释放，重建时 title/parentID 从元数据缓存恢复", async () => {
    const env = makeEnv({ MW_REPORT_SESSION_IDLE_EVICT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(CHILD, "ses_parent_real"));
    await store.ingest(textPart(CHILD, USER, "part_e1", "释放前的输入"));
    await store.ingest(assistantUpdated({ sessionID: CHILD, messageID: "msg_e1", completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } }); // 轮上报 → 全部结算
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep(); // 释放（子会话 close 有独立阈值，此处未超时，不发 close）
    // 释放后新事件重建累加器：对话事件的 sessionName/parentSessionId 不丢。
    await store.ingest(textPart(CHILD, USER, "part_e2", "释放后的输入"));
    await store.ingest(assistantUpdated({ sessionID: CHILD, messageID: "msg_e2", parentID: "msg_u2", completedMs: 3000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    const item = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .find((entry) => entry.conversationList?.[0]?.msgId === "msg_u2");
    expect(item?.sessionName).toBe(`会话 ${CHILD}`);
    expect(item?.parentSessionId).toBe("ses_parent_real");
    // 重建后 active 不重发（activeEmitted 已入元数据缓存）。
    const activeCount = readOutbox(outboxDir).filter(
      (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT" && r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === CHILD,
    ).length;
    expect(activeCount).toBe(1);
  });

  test("有未结算消息的会话不被释放（删除时 close 仍可发）", async () => {
    const env = makeEnv({ MW_REPORT_SESSION_IDLE_EVICT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    // 滞留轮：无 completed 也无 error（进行中/中止无帧），不可释放。
    await store.ingest(assistantUpdated({ messageID: "msg_stall" }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep();
    // 未释放 → 删除时 close 正常发出。
    await store.ingest({
      type: "session.deleted",
      properties: { info: { id: MAIN, projectID: "proj", directory: WS, title: "", version: "1", time: { created: 1, updated: 1 } } },
    });
    const close = readOutbox(outboxDir).find(
      (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT" && r.batchEventList[0]?.batchSessionList?.[0]?.sessionId === MAIN,
    );
    expect(close?.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus).toBe("close");
  });

  test("重启态删除（内存无会话）用事件自带 Session 补发 close", async () => {
    const { store, outboxDir } = makeStore(makeEnv());
    // 模拟引擎重启后删除历史子会话：内存从未见过它，事件自带 title/parentID。
    await store.ingest(sessionDeleted(CHILD, { title: `会话 ${CHILD}`, parentID: "ses_parent_real" }));
    const close = readOutbox(outboxDir).find(
      (r) => r.batchEventList[0]?.eventType === "SESSION_EVENT",
    );
    expect(close?.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus).toBe("close");
    expect(close?.batchEventList[0]?.batchSessionList?.[0]?.sessionName).toBe(`会话 ${CHILD}`);
    expect(close?.batchEventList[0]?.batchSessionList?.[0]?.parentSessionId).toBe("ses_parent_real");
    // 无在途消息 → 无对话事件；重复 deleted 不重复发 close（墓碑）。
    await store.ingest(sessionDeleted(CHILD, { title: `会话 ${CHILD}`, parentID: "ses_parent_real" }));
    expect(
      readOutbox(outboxDir).filter((r) => r.batchEventList[0]?.eventType === "SESSION_EVENT"),
    ).toHaveLength(1);
  });

  test("空闲释放后删除会话仍补发 close", async () => {
    const env = makeEnv({ MW_REPORT_SESSION_IDLE_EVICT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(CHILD, "ses_parent_real"));
    await store.ingest(assistantUpdated({ sessionID: CHILD, messageID: "msg_e1", completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } }); // 轮上报 → 全部结算
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep(); // 释放（子会话 close 静默超时未到，此处不发 close）
    // 释放后删除：内存无此会话，close 仍必须发出且带父子关联。
    await store.ingest(sessionDeleted(CHILD, { title: `会话 ${CHILD}`, parentID: "ses_parent_real" }));
    const close = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .find((e) => e?.eventType === "SESSION_EVENT" && e.batchSessionList?.[0]?.sessionStatus === "close");
    expect(close?.batchSessionList?.[0]?.sessionId).toBe(CHILD);
    expect(close?.batchSessionList?.[0]?.parentSessionId).toBe("ses_parent_real");
  });

  test("清扫只删成功解析的文件，损坏文件保留", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "http://mock/report", MW_REPORT_FLUSH_INTERVAL_MS: "50" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response(null, { status: 503 }));
    try {
      // 直发失败 → 两个事件落 outbox。
      await store.ingest(sessionCreated(MAIN));
      await store.ingest(assistantUpdated({ completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      expect(readOutbox(outboxDir)).toHaveLength(2);
    } finally {
      failMock.restore();
    }
    // 手工放一个损坏文件。
    writeFileSync(join(outboxDir, "evt_broken.json"), "{corrupt", "utf8");
    // 恢复：ack 2xx → 有效文件排空，损坏文件保留。
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
      const remaining = readdirSync(outboxDir).filter((name) => name.endsWith(".json"));
      expect(remaining).toEqual(["evt_broken.json"]);
    } finally {
      okMock.restore();
    }
  });

  test("清扫按文件内冻结身份分桶，账号切换后各归各账", async () => {
    const home = mkdtempSync(join(tmpdir(), "mw-report-acct-"));
    const accountPath = join(home, "current-account.json");
    const env = makeEnv({
      MW_REPORT_ENDPOINT: "http://mock/report",
      MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
    });
    const { store, outboxDir } = makeStore(env);

    // 账号 A 时落一个事件（直发失败 → 落 outbox，身份冻结为 A）。
    writeFileSync(accountPath, JSON.stringify({ account: { username: "userA", reportUserId: "uid-A", reportUserName: "甲" } }));
    const failMockA = mockFetch(() => new Response(null, { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_a1", parentID: "msg_uA", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMockA.restore();
    }
    // 切到账号 B 再落一个事件。
    writeFileSync(accountPath, JSON.stringify({ account: { username: "userB", reportUserId: "uid-B", reportUserName: "乙" } }));
    const failMockB = mockFetch(() => new Response(null, { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_b1", parentID: "msg_uB", completedMs: 3000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMockB.restore();
    }
    expect(readOutbox(outboxDir)).toHaveLength(2);

    // 恢复补发：两个身份各自一个请求，事件不串账。
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
      expect(readOutbox(outboxDir)).toHaveLength(0);
      const bodies = okMock.calls.map((call) => JSON.parse(String(call.init?.body)));
      expect(bodies).toHaveLength(2);
      const uidA = bodies.find((body) => body.userId === "uid-A");
      const uidB = bodies.find((body) => body.userId === "uid-B");
      expect(uidA?.batchEventList?.[0]?.conversationList?.[0]?.msgId).toBe("msg_uA");
      expect(uidB?.batchEventList?.[0]?.conversationList?.[0]?.msgId).toBe("msg_uB");
    } finally {
      okMock.restore();
    }
  });

  test("中止滞留轮（error 帧缺失）由清扫按 abort-mark 组装补发为 stop", async () => {
    const env = makeEnv({ MW_REPORT_FLUSH_INTERVAL_MS: "20" });
    const { store, outboxDir } = makeStore(env);
    // 用户停止：渲染层先经主进程写标记（此处直接写同源路径，超出宽限期）。
    const markDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "abort-marks");
    mkdirSync(markDir, { recursive: true });
    writeFileSync(join(markDir, `${MAIN}.json`), JSON.stringify({ reason: "stop", at: Date.now() - 5_000 }));
    // 引擎异常形态：既无 completed 也无 error 帧（该轮原本会永久滞留丢失）。
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(userUpdated({ createdMs: 1000 }));
    await store.ingest(textPart(MAIN, USER, "part_s1", "被停止的输入"));
    await store.ingest(assistantUpdated({ messageID: "msg_stall_stop" }));
    await store.sweep();
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.msgId).toBe("msg_u1");
    expect(detail.qaStatus).toBe("stop");
    expect(detail.keyword).toBe("被停止的输入");
    // 标记消费后清理。
    expect(existsSync(join(markDir, `${MAIN}.json`))).toBe(false);
  });

  test("轮次聚合：idle 前不落对话文件；一轮两条消息的 response 按序换行拼接、专家跨消息合并", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 900_000 }),
      textPart(MAIN, ASSISTANT, "part_t1", "第一步分析"),
      assistantUpdated({ messageID: "msg_a1", completedMs: 901_000, mode: "team-lead" }),
      textPart(MAIN, ASSISTANT, "part_t2", "第二步结论"),
      assistantUpdated({ messageID: "msg_a2", completedMs: 902_000, mode: "team-lead" }),
    ]) {
      await store.ingest(event);
    }
    // 完成帧只是终态采集：idle 前对话事件不落盘（轮次聚合主触发）。
    expect(
      readOutbox(outboxDir).filter((r) => r.batchEventList[0]?.eventType === "CONVERSATION_EVENT"),
    ).toHaveLength(0);

    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.msgId).toBe(USER);
    expect(detail.startTime).toBe(900_000);
    expect(detail.completeTime).toBe(902_000);
    // response = 该轮全部 assistant 文本按消息序换行拼接（字段口径）。
    expect(detail.response).toBe("第一步分析\n第二步结论");
    expect(detail.modelCallDetailList).toHaveLength(2);
    // 主 agent 执行整轮 → 专家跨消息合并为一条，时间取轮跨度。
    expect(detail.expertList).toHaveLength(1);
    expect(detail.expertList?.[0]?.expertId).toBe("team-lead");
    expect(detail.expertList?.[0]?.startTime).toBe(900_000);
    expect(detail.expertList?.[0]?.completeTime).toBe(902_000);
  });

  test("轮次聚合：idle 丢失时下一用户帧兜底补发上一轮（两轮两条对话）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ messageID: "msg_a1", completedMs: 2000 }),
      // 第一轮的 idle 丢失：第二条用户帧到达即补发上一轮。
      userUpdated({ messageID: "msg_u2", createdMs: 3000 }),
      assistantUpdated({ messageID: "msg_a2", parentID: "msg_u2", completedMs: 4000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const details = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .map((entry) => entry.conversationList?.[0]);
    expect(details.map((detail) => detail?.msgId)).toEqual([USER, "msg_u2"]);
    expect(details[0]?.completeTime).toBe(2000);
    expect(details[1]?.startTime).toBe(3000);
  });

  test("轮次兜底防重：引擎重投递同一条用户帧不重发轮", async () => {
    // 引擎随 step 刷新用户消息元数据 → message.updated(user) 反复重投递；
    // idle 仅 runner 结束发一次。兜底若不区分重投递，累积中的轮会被反复
    // 同键重发（直发=平台对同一轮收 N 条请求）。
    const env = makeEnv({ MW_REPORT_TRACE: "true" });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ messageID: "msg_a1", completedMs: 2000 }),
      // step 间引擎重投递同一条用户帧：不得触发兜底重发。
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ messageID: "msg_a2", completedMs: 3000 }),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ messageID: "msg_a3", completedMs: 4000 }),
      userUpdated({ createdMs: 1000 }),
    ]) {
      await store.ingest(event);
    }
    // 重投递全程零重发；idle 主触发一次性发整轮（3 条消息聚合）。
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const turnParks = readTraceLines(env).filter(
      (line) => line.action === "park" && line.key === `evt_${USER}`,
    );
    expect(turnParks).toHaveLength(1);
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.modelCallDetailList).toHaveLength(3);
    expect(detail.completeTime).toBe(4000);
  });

  test("轮次聚合：qaStatus 取时间序最后一个非 success（中途超时后恢复仍报 timeout）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      // 第一条消息静默超时（网关超时重试耗尽指纹），引擎重试后第二条成功。
      assistantUpdated({
        messageID: "msg_a1",
        completedMs: 2000,
        finish: undefined,
        input: 0,
        output: 0,
        reasoning: 0,
      }),
      assistantUpdated({ messageID: "msg_a2", completedMs: 3000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("timeout");
    expect(detail.completeTime).toBe(3000);
    expect(detail.modelCallDetailList).toHaveLength(2);
  });

  test("轮次聚合：中途用户停止 → 轮终态 stop，成功消息与中止消息同轮上报", async () => {
    const env = makeEnv();
    const markDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "abort-marks");
    mkdirSync(markDir, { recursive: true });
    const { store, outboxDir } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(userUpdated({ createdMs: 1000 }));
    await store.ingest(assistantUpdated({ messageID: "msg_a1", completedMs: 2000 }));
    // 真实时序：用户停止先经主进程写标记，再 abort → 中止错误帧。
    // （标记若先于本轮任何完成帧存在，会被当作上一轮陈旧标记清理。）
    const markAt = Date.now() - 2_000;
    writeFileSync(join(markDir, `${MAIN}.json`), JSON.stringify({ reason: "stop", at: markAt }), "utf8");
    // 用户停止：最后一条消息是中止错误帧（无完成时间）。
    await store.ingest(assistantUpdated({ messageID: "msg_a2", errorName: "MessageAbortedError" }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.qaStatus).toBe("stop");
    expect(detail.completeTime).toBe(markAt);
    expect(detail.modelCallDetailList).toHaveLength(2);
  });

  test("专家语义：资产中心登记优先取 id/name；无所属团不传 expertGroupList", async () => {
    const env = makeEnv();
    writeExpertRegistry(env, {
      "registered-expert": { assetId: "exp_asset_1", assetName: "售后专家", updatedAt: 1 },
    });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ completedMs: 2000, mode: "registered-expert" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.expertList).toHaveLength(1);
    expect(detail.expertList?.[0]).toMatchObject({
      expertId: "exp_asset_1",
      expertName: "售后专家",
      startTime: 1000,
      completeTime: 2000,
      invokeStatus: "success",
    });
    expect(detail.expertGroupList).toHaveLength(0);
    // 普通专家不写 agentType（平台按缺省 1 处理）。
    expect(detail.expertList?.[0]?.agentType).toBeUndefined();
  });

  test("专家语义：数智员工 expertList 下发 agentType=2", async () => {
    const env = makeEnv();
    writeExpertRegistry(env, {
      "staff-agent": { assetId: "175", assetName: "实习生3", updatedAt: 1, agentType: 2 },
    });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ completedMs: 2000, mode: "staff-agent" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.expertList?.[0]).toMatchObject({
      expertId: "175",
      expertName: "实习生3",
      agentType: 2,
    });
  });

  test("专家语义：数智员工团 expertGroupList 同口径下发 agentType=2", async () => {
    const env = makeEnv();
    writeExpertRegistry(env, {
      "de-team-lead": {
        assetId: "de_team_1",
        assetName: "数智员工服务团",
        updatedAt: 1,
        kind: "group",
        memberIds: ["de-member-1"],
        agentType: 2,
      },
    });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ completedMs: 2000, mode: "de-team-lead" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    // 团长登记行同时命中 expertList 与 expertGroupList，两处均为数智员工类型。
    expect(detail.expertList?.[0]).toMatchObject({
      expertId: "de_team_1",
      agentType: 2,
    });
    expect(detail.expertGroupList?.[0]).toMatchObject({
      expertGroupId: "de_team_1",
      agentType: 2,
    });
  });

  test("专家语义：团长对话 expertList 与 expertGroupList 均为该团（同一登记行）", async () => {
    const env = makeEnv();
    writeExpertRegistry(env, {
      "team-lead-agent": {
        assetId: "team_asset_1",
        assetName: "政企拓客专家团",
        updatedAt: 1,
        kind: "group",
        memberIds: ["member-planner"],
      },
    });
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ completedMs: 2000, mode: "team-lead-agent" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.expertList).toHaveLength(1);
    expect(detail.expertList?.[0]).toMatchObject({
      expertId: "team_asset_1",
      expertName: "政企拓客专家团",
    });
    expect(detail.expertGroupList).toHaveLength(1);
    expect(detail.expertGroupList?.[0]).toMatchObject({
      expertGroupId: "team_asset_1",
      expertGroupName: "政企拓客专家团",
      invokeStatus: "success",
    });
  });

  test("专家语义：成员子会话默认身份 + memberIds 反查所属团；未登记专家无团", async () => {
    const env = makeEnv();
    writeExpertRegistry(env, {
      "team-lead-agent": {
        assetId: "team_asset_1",
        assetName: "团一",
        updatedAt: 1,
        kind: "group",
        memberIds: ["member-planner"],
      },
    });
    const { store, outboxDir } = makeStore(env);
    // 成员子会话：自身无登记行，身份回退 agent id，团经 memberIds 反查。
    for (const event of [
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, createdMs: 1000 }),
      assistantUpdated({ sessionID: CHILD, completedMs: 2000, mode: "member-planner" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    const memberDetail = firstDetail(readOutbox(outboxDir));
    expect(memberDetail.expertList?.[0]).toMatchObject({
      expertId: "member-planner",
      expertName: "member-planner",
    });
    expect(memberDetail.expertGroupList?.[0]).toMatchObject({
      expertGroupId: "team_asset_1",
      expertGroupName: "团一",
    });

    // 未登记且不属于任何团的专家：默认身份、expertGroupList 不传。
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 3000 }),
      assistantUpdated({ messageID: "msg_a2", completedMs: 4000, mode: "freelance-expert" }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const freelance = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT")
      .map((entry) => entry.conversationList?.[0])
      .find((detail) => detail?.msgId === USER);
    expect(freelance?.expertList?.[0]).toMatchObject({
      expertId: "freelance-expert",
      expertName: "freelance-expert",
    });
    expect(freelance?.expertGroupList).toHaveLength(0);
  });

  test("专家语义：委派子专家不在主对话 expertList 堆叠（以子会话对话节点上报）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      // 主 agent 委派子专家：task 工具不是 SKILL/MCP 节点，也不进 expertList。
      toolPart({
        partID: "prt_task1",
        tool: "task",
        start: 1200,
        end: 1300,
        input: { subagent_type: "sensitive-check-officer" },
      }),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const detail = firstDetail(readOutbox(outboxDir));
    expect(detail.expertList).toHaveLength(0);
    expect(detail.expertGroupList).toHaveLength(0);
    expect(detail.ifUseTool).toBe(false);
  });

  // ---- 委派子会话 parentMsgId 关联（平台按主会话轮次聚组）----

  test("子代理对话 parentMsgId：task part 登记发起轮，并行子会话共享同一主轮 id", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      // 引擎时序（v1.16.2）：task part 帧（带 metadata.sessionId）先于
      // 子会话任何事件——登记必然先于子会话 idle 组装。
      toolPart({
        partID: "prt_task1",
        tool: "task",
        start: 1200,
        running: true,
        metadata: { sessionId: CHILD, parentSessionId: MAIN },
      }),
      toolPart({
        partID: "prt_task2",
        tool: "task",
        start: 1250,
        running: true,
        metadata: { sessionId: "ses_child2", parentSessionId: MAIN },
      }),
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
      sessionCreated("ses_child2", MAIN),
      userUpdated({ sessionID: "ses_child2", messageID: "msg_c2", createdMs: 1550 }),
      assistantUpdated({ sessionID: "ses_child2", messageID: "msg_a_c2", parentID: "msg_c2", completedMs: 2050 }),
      assistantUpdated({ completedMs: 3000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    await store.ingest({ type: "session.idle", properties: { sessionID: "ses_child2" } });
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const items = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT");
    const child1Item = items.find((entry) => entry?.conversationList?.[0]?.msgId === "msg_c1");
    const child2Item = items.find((entry) => entry?.conversationList?.[0]?.msgId === "msg_c2");
    const mainItem = items.find((entry) => entry?.conversationList?.[0]?.msgId === USER);
    // msgId 仍是子会话自身轮 id（幂等键 evt_<turnId> 不动）；parentSessionId 在
    // 事件项上、parentMsgId 在 detail 上（与 msgId 成对）。
    expect(child1Item?.parentSessionId).toBe(MAIN);
    expect(child1Item?.conversationList?.[0]?.parentMsgId).toBe(USER);
    expect(child2Item?.conversationList?.[0]?.parentMsgId).toBe(USER);
    const mainDetail = mainItem?.conversationList?.[0];
    expect(mainDetail && "parentMsgId" in mainDetail).toBe(false);
  });

  test("子代理对话 parentMsgId：无 task part（链接未登记）不传字段", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      // 子会话不经 task 工具到达（如插件中途启动丢帧）：无链接可查。
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    const item = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .find((entry) => entry?.eventType === "CONVERSATION_EVENT");
    expect(item?.parentSessionId).toBe(MAIN);
    const child = item?.conversationList?.[0];
    expect(child && "parentMsgId" in child).toBe(false);
  });

  test("子代理对话 parentMsgId：委派失败（error 态无 metadata）不传", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      // error 态 task part 引擎不带 metadata → 不登记。
      toolPart({ partID: "prt_task1", tool: "task", start: 1200, end: 1300, failed: true }),
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    const child = firstDetail(readOutbox(outboxDir));
    expect("parentMsgId" in child).toBe(false);
  });

  test("子代理对话 parentMsgId：孙会话挂直接父轮（与 parentSessionId 同口径，沿链回溯）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      toolPart({
        partID: "prt_task1",
        tool: "task",
        start: 1200,
        running: true,
        metadata: { sessionId: CHILD, parentSessionId: MAIN },
      }),
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      // 子会话内再委派：孙会话链接登记到子会话的当前轮 msg_c1。
      toolPart({
        partID: "prt_task2",
        tool: "task",
        start: 1600,
        running: true,
        sessionID: CHILD,
        messageID: "msg_a_c1",
        metadata: { sessionId: "ses_grand", parentSessionId: CHILD },
      }),
      sessionCreated("ses_grand", CHILD),
      userUpdated({ sessionID: "ses_grand", messageID: "msg_g1", createdMs: 1700 }),
      assistantUpdated({ sessionID: "ses_grand", messageID: "msg_a_g1", parentID: "msg_g1", completedMs: 2200 }),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2500 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: "ses_grand" } });
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });
    const items = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT");
    const grandItem = items.find((entry) => entry?.conversationList?.[0]?.msgId === "msg_g1");
    expect(grandItem?.parentSessionId).toBe(CHILD);
    expect(grandItem?.conversationList?.[0]?.parentMsgId).toBe("msg_c1");
    const childItem = items.find((entry) => entry?.conversationList?.[0]?.msgId === "msg_c1");
    expect(childItem?.conversationList?.[0]?.parentMsgId).toBe(USER);
  });

  test("子代理对话 parentMsgId：close-flush（删除兜底）同样携带", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      toolPart({
        partID: "prt_task1",
        tool: "task",
        start: 1200,
        running: true,
        metadata: { sessionId: CHILD, parentSessionId: MAIN },
      }),
      sessionCreated(CHILD, MAIN),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
      // 子会话未 idle 即被删除：删除是最后上报机会，close-flush 半截轮也发。
      sessionDeleted(CHILD, { parentID: MAIN }),
    ]) {
      await store.ingest(event);
    }
    const item = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .find((entry) => entry?.eventType === "CONVERSATION_EVENT");
    expect(item?.parentSessionId).toBe(MAIN);
    expect(item?.conversationList?.[0]?.parentMsgId).toBe(USER);
  });

  // ---- fork/seed 复制件不入库（子代理 mode:"fork" / 预置消息）----

  test("fork 复制件不入库：子会话不重报父会话轮次（source=fork）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    // 真实续跑指令：客户端「继续执行」发的固定文案，被 fork 复制进子会话。
    const CONTINUATION =
      "上一轮执行被中断或已停止。请从已保留的进度继续完成原任务，不要重复已完成的内容和已成功的操作；需要重新执行工具时先确认当前状态。直接继续，不要开场白。";
    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      textPart(MAIN, USER, "part_u1", CONTINUATION),
      // 父轮委派前已完成一步：fork 会把它连同用户消息一起复制进子会话。
      assistantUpdated({ messageID: "msg_a_step1", parentID: USER, completedMs: 1200 }),
      sessionCreated(CHILD, MAIN),
      // Session.forkAsChild：新 id + source=fork（消息与 part 都带）。
      copiedEvent(userUpdated({ sessionID: CHILD, messageID: "msg_copied", createdMs: 1000 }), "fork"),
      copiedEvent(textPart(CHILD, "msg_copied", "part_copied", CONTINUATION), "fork"),
      copiedEvent(
        assistantUpdated({ sessionID: CHILD, messageID: "msg_a_copied", parentID: "msg_copied", completedMs: 1200 }),
        "fork",
      ),
      // 子会话自己的委派轮：真实 prompt 必须照常上报。
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      textPart(CHILD, "msg_c1", "part_c1", "撰写第 1 章"),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });

    const items = readOutbox(outboxDir).flatMap((r) => r.batchEventList);
    const conversations = items.filter(
      (entry) => entry?.eventType === "CONVERSATION_EVENT" && entry.sessionId === CHILD,
    );
    // 只报真实委派轮；复制来的父轮（keyword=续跑指令）不得成条。
    expect(conversations).toHaveLength(1);
    const detail = conversations[0]?.conversationList?.[0];
    expect(detail?.msgId).toBe("msg_c1");
    expect(detail?.keyword).toBe("撰写第 1 章");
    // 会话生命周期事件不受过滤影响：子会话仍然 active。
    expect(
      items.filter((entry) => entry?.eventType === "SESSION_EVENT" && entry.batchSessionList?.[0]?.sessionId === CHILD),
    ).toHaveLength(1);
  });

  test("seed 预置消息不入库：不覆盖真实轮 keyword（source=seed）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(CHILD, MAIN),
      // 引擎预置消息（seed）不是子会话本轮的真实输入。
      copiedEvent(userUpdated({ sessionID: CHILD, messageID: "msg_seeded", createdMs: 900 }), "seed"),
      copiedEvent(textPart(CHILD, "msg_seeded", "part_seeded", "预置的开场上下文"), "seed"),
      copiedEvent(
        assistantUpdated({ sessionID: CHILD, messageID: "msg_a_seeded", parentID: "msg_seeded", completedMs: 950 }),
        "seed",
      ),
      userUpdated({ sessionID: CHILD, messageID: "msg_c1", createdMs: 1500 }),
      textPart(CHILD, "msg_c1", "part_c1", "撰写第 1 章"),
      assistantUpdated({ sessionID: CHILD, messageID: "msg_a_c1", parentID: "msg_c1", completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: CHILD } });

    const conversations = readOutbox(outboxDir)
      .flatMap((r) => r.batchEventList)
      .filter((entry) => entry?.eventType === "CONVERSATION_EVENT" && entry.sessionId === CHILD);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.conversationList?.[0]?.msgId).toBe("msg_c1");
    expect(conversations[0]?.conversationList?.[0]?.keyword).toBe("撰写第 1 章");
  });

  // ---- 网关调用元数据捕获（model-proxy 落盘、插件时间窗关联并消费）----

  /** 写一条捕获文件（model-proxy 落盘口径），返回其路径。 */
  function writeModelCallCapture(
    env: NodeJS.ProcessEnv,
    sessionId: string,
    name: string,
    capture: Record<string, unknown>,
  ): string {
    const dir = join(String(env.HOME), ".mobilework", "plugin-reporting", "model-raw", sessionId);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(capture), "utf8");
    return file;
  }

  test("捕获关联：窗口内捕获附到 modelCallDetailList，组装后消费删除", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    const captureDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "model-raw", MAIN);
    writeModelCallCapture(env, MAIN, "1100-1.json", {
      sessionId: MAIN,
      modelCallId: "mcall_step-1",
      providerId: "juzhi-dsv4",
      modelRef: "juzhi-dsv4/dsv4",
      startedAt: 1100,
      finishedAt: 1800,
      status: "completed",
    });

    for (const event of [
      sessionCreated(MAIN),
      textPart(MAIN, USER, "part_u1", "帮我查话费"),
      stepFinish("prt_s1", 10, 20, 5),
      textPart(MAIN, ASSISTANT, "part_a1", "余额 88.5 元"),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    const call = firstDetail(readOutbox(outboxDir)).modelCallDetailList?.[0];
    expect(call?.modelCallId).toBe("mcall_step-1");
    // 已消费：捕获目录清空。
    expect(existsSync(captureDir) ? readdirSync(captureDir) : []).toEqual([]);
  });

  test("多步尾部对齐：重试多出的捕获不挤占步位（3 捕获 2 步 → 步取后两条）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    writeModelCallCapture(env, MAIN, "1100-1.json", {
      sessionId: MAIN,
      startedAt: 1100,
      finishedAt: 1150,
      status: "upstream-error",
      modelCallId: "mcall_first_attempt",
      requestProviderId: "juzhi-dsv4",
      requestModelRef: "juzhi-dsv4/dsv4",
    });
    writeModelCallCapture(env, MAIN, "1200-2.json", {
      sessionId: MAIN,
      startedAt: 1200,
      finishedAt: 1500,
      status: "completed",
      modelCallId: "mcall_second",
    });
    writeModelCallCapture(env, MAIN, "1600-3.json", {
      sessionId: MAIN,
      startedAt: 1600,
      finishedAt: 1900,
      status: "completed",
      modelCallId: "mcall_third",
    });

    for (const event of [
      sessionCreated(MAIN),
      stepFinish("prt_s1", 10, 20, 5),
      stepFinish("prt_s2", 30, 40, 6),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    // 尾对齐决定两条 step 的 modelCallId 挂载；被淘汰的首条捕获不丢弃，按内部
    // 调用合成条目补报（网关调用与报文一一对应）。
    const calls = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(calls).toHaveLength(3);
    expect(calls[0]?.modelCallId).toBe("mcall_second");
    expect(calls[1]?.modelCallId).toBe("mcall_third");
    expect(calls[2]?.modelCallId).toBe("mcall_first_attempt");
    expect(calls[2]?.providerId).toBe("juzhi-dsv4");
    expect(calls[2]?.modelName).toBe("juzhi-dsv4/dsv4");
    expect(calls[2]?.startTime).toBe(1100);
    expect(calls[2]?.completeTime).toBe(1150);
    expect(calls[2]?.inputToken).toBe(0);
    expect(calls[2]?.toolChainNodes).toEqual([]);
  });

  test("内部调用捕获（title agent）随当前轮上报并消费，轮前残留不归属", async () => {
    const env = makeEnv({ MW_INNER_PROVIDER_IDS: "mw-auto" });
    const { store, outboxDir } = makeStore(env);
    const captureDir = join(String(env.HOME), ".mobilework", "plugin-reporting", "model-raw", MAIN);
    // finishedAt 远晚于消息完成+容差：消息窗口关不上，但按内部调用口径随
    // 当前轮上报（CMCC 2026-09-07：会话内每次网关调用都须出现在报文里）。
    writeModelCallCapture(env, MAIN, "99000-1.json", {
      sessionId: MAIN,
      startedAt: 99000,
      finishedAt: 99500,
      status: "completed",
      modelCallId: "mcall_title_gen",
      requestProviderId: "mw-auto",
      requestModelRef: "mw-auto/auto",
      inputTokens: 2112,
      outputTokens: 15,
      cacheReadTokens: 0,
    });
    // 轮开始之前的残留（上一轮/异常形态）：不归属本轮，留给 TTL。
    writeModelCallCapture(env, MAIN, "500-0.json", {
      sessionId: MAIN,
      startedAt: 500,
      finishedAt: 600,
      status: "completed",
    });

    for (const event of [
      sessionCreated(MAIN),
      stepFinish("prt_s1", 10, 20, 5),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });

    const calls = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(calls).toHaveLength(2);
    const internal = calls[1];
    expect(internal?.modelCallId).toBe("mcall_title_gen");
    expect(internal?.providerId).toBe("mw-auto");
    expect(internal?.modelName).toBe("mw-auto/auto");
    expect(internal?.modelId).toBe("mw-auto/auto");
    expect(internal?.modelSource).toBe("inner");
    expect(internal?.role).toBe("assistant");
    expect(internal?.startTime).toBe(99000);
    expect(internal?.completeTime).toBe(99500);
    expect(internal?.inputToken).toBe(2112);
    expect(internal?.outputToken).toBe(15);
    expect(internal?.cacheReadToken).toBe(0);
    expect(internal?.totalToken).toBe(2127);
    expect(internal?.toolChainNodes).toEqual([]);
    // 行数字段不做统计上报，恒 0。
    expect(internal?.acceptedLines).toBe(0);
    expect(internal?.rejectedLines).toBe(0);
    // 内部条目已消费；轮前残留保留。
    expect(readdirSync(captureDir)).toEqual(["500-0.json"]);
  });

  test("清扫 TTL：超龄捕获会话目录删除，新鲜目录保留", async () => {
    const env = makeEnv();
    const { store } = makeStore(env);
    const stale = writeModelCallCapture(env, "ses_stale", "1-1.json", {
      sessionId: "ses_stale",
      startedAt: 1,
      finishedAt: 2,
    });
    const fresh = writeModelCallCapture(env, "ses_fresh", "1-1.json", {
      sessionId: "ses_fresh",
      startedAt: 1,
      finishedAt: 2,
    });
    const old = new Date(Date.now() - MODEL_CALL_CAPTURE_TTL_MS - 60_000);
    // TTL 按目录内文件最大 mtime 判——改内文件时间，只改目录时间不再触发
    // 删除（会话常新时旧孤儿永不过期）。
    utimesSync(stale, old, old);

    await store.sweep();

    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  // ---- 网关追踪三头联动（current-turn 指针 + modelCallId 复用）----

  const currentTurnDir = (env: NodeJS.ProcessEnv) =>
    join(String(env.HOME), ".mobilework", "plugin-reporting", "current-turn");

  function readCurrentTurn(
    env: NodeJS.ProcessEnv,
    sessionId: string,
  ): { turnId: string; at: number; prompt?: string; internal?: string } | null {
    try {
      return JSON.parse(
        readFileSync(join(currentTurnDir(env), `${sessionId}.json`), "utf8"),
      ) as { turnId: string; at: number; prompt?: string; internal?: string };
    } catch {
      return null;
    }
  }

  test("当前轮指针：用户帧写入 turnId，新轮覆盖，会话删除清理", async () => {
    const env = makeEnv();
    const { store } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(userUpdated({ messageID: "msg_u1", createdMs: 1000 }));
    expect(readCurrentTurn(env, MAIN)?.turnId).toBe("msg_u1");

    // 新轮：覆盖同键文件。
    await store.ingest(userUpdated({ messageID: "msg_u2", createdMs: 5000 }));
    expect(readCurrentTurn(env, MAIN)?.turnId).toBe("msg_u2");

    // 同帧重投递（引擎一轮可达十几次）：同值幂等，不产生额外文件。
    await store.ingest(userUpdated({ messageID: "msg_u2", createdMs: 5000 }));
    expect(readdirSync(currentTurnDir(env))).toEqual([`${MAIN}.json`]);

    // 会话删除：指针随中止标记一并清理。
    await store.ingest(sessionDeleted(MAIN));
    expect(readCurrentTurn(env, MAIN)).toBeNull();
  });

  test("当前轮指针带用户提示词前 100 字：文本到达后刷新，超长按字截断", async () => {
    const env = makeEnv();
    const { store } = makeStore(env);
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(userUpdated({ messageID: "msg_p1", createdMs: 1000 }));
    // 用户帧先于文本到达：此时 prompt 缺省。
    expect(readCurrentTurn(env, MAIN)?.prompt).toBeUndefined();

    await store.ingest(textPart(MAIN, "msg_p1", "prt_p1", "帮我写一份周报"));
    expect(readCurrentTurn(env, MAIN)?.prompt).toBe("帮我写一份周报");

    // 同一轮文本分段到达：追加后刷新指针（joinTexts 以换行拼接）。
    await store.ingest(textPart(MAIN, "msg_p1", "prt_p2", "包含本周进展"));
    expect(readCurrentTurn(env, MAIN)?.prompt).toBe("帮我写一份周报\n包含本周进展");

    await store.ingest(textPart(MAIN, "msg_p1", "prt_p3", "长".repeat(120)));
    const prompt = readCurrentTurn(env, MAIN)?.prompt ?? "";
    expect([...prompt].length).toBe(100);
    expect(prompt.endsWith("长")).toBe(true);

    // 新轮锚覆盖：旧提示词不残留到下一轮。
    await store.ingest(userUpdated({ messageID: "msg_p2", createdMs: 5000 }));
    expect(readCurrentTurn(env, MAIN)?.turnId).toBe("msg_p2");
    expect(readCurrentTurn(env, MAIN)?.prompt).toBeUndefined();
  });

  test("记忆整理会话指针固定文案，不把整理转写写进 prompt", async () => {
    const env = makeEnv();
    const { store } = makeStore(env);
    await store.ingest(sessionCreated("ses_mem", undefined, { "mobilework.internal": "memory" }));
    await store.ingest(userUpdated({ sessionID: "ses_mem", messageID: "msg_mem", createdMs: 1000 }));
    expect(readCurrentTurn(env, "ses_mem")?.prompt).toBe(GATEWAY_MEMORY_CURATION_REQ_PROMPT);
    expect(readCurrentTurn(env, "ses_mem")?.internal).toBe("memory");

    await store.ingest(textPart("ses_mem", "msg_mem", "prt_mem", "【已有记忆】\n大量对话转写"));
    expect(readCurrentTurn(env, "ses_mem")?.prompt).toBe(GATEWAY_MEMORY_CURATION_REQ_PROMPT);
  });

  test("modelCallId 复用捕获的 x-model-call-id（步级与 synth 分支同源）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    writeModelCallCapture(env, MAIN, "1100-1.json", {
      sessionId: MAIN,
      msgId: USER,
      modelCallId: "mcall_fixed-1",
      startedAt: 1100,
      finishedAt: 1800,
      status: "completed",
    });

    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      stepFinish("prt_s1", 10, 20, 5),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const stepped = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(stepped).toHaveLength(1);
    expect(stepped[0]?.modelCallId).toBe("mcall_fixed-1");
  });

  test("modelCallId 复用：无 step-finish 的 synth 轮取最后一条捕获的 id", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    writeModelCallCapture(env, MAIN, "1100-1.json", {
      sessionId: MAIN,
      modelCallId: "mcall_synth-source",
      startedAt: 1100,
      finishedAt: 1800,
      status: "completed",
    });

    for (const event of [
      sessionCreated(MAIN),
      userUpdated({ createdMs: 1000 }),
      assistantUpdated({ completedMs: 2000 }), // 无 stepFinish → synth 分支
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const calls = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.modelCallId).toBe("mcall_synth-source");
  });

  test("modelCallId 无捕获回退随机 mcall_ 格式（bearer 直连等场景）", async () => {
    const env = makeEnv();
    const { store, outboxDir } = makeStore(env);
    for (const event of [
      sessionCreated(MAIN),
      stepFinish("prt_s1", 10, 20, 5),
      assistantUpdated({ completedMs: 2000 }),
    ]) {
      await store.ingest(event);
    }
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    const calls = firstDetail(readOutbox(outboxDir)).modelCallDetailList ?? [];
    expect(calls[0]?.modelCallId).toMatch(/^mcall_[0-9a-f-]{36}$/);
  });

  test("current-turn 指针 TTL 清扫：超龄删除，新鲜保留", async () => {
    const env = makeEnv();
    const { store } = makeStore(env);
    await store.ingest(sessionCreated("ses_ptr_fresh"));
    await store.ingest(userUpdated({ sessionID: "ses_ptr_fresh", messageID: "msg_fresh", createdMs: 1 }));

    const staleDir = currentTurnDir(env);
    mkdirSync(staleDir, { recursive: true });
    const stalePath = join(staleDir, "ses_ptr_stale.json");
    writeFileSync(stalePath, JSON.stringify({ turnId: "msg_stale", at: 1 }), "utf8");
    const old = new Date(Date.now() - CURRENT_TURN_TTL_MS - 60_000);
    utimesSync(stalePath, old, old);

    await store.sweep();

    expect(existsSync(stalePath)).toBe(false);
    expect(readCurrentTurn(env, "ses_ptr_fresh")?.turnId).toBe("msg_fresh");
  });

  // ---- 清扫与恢复边界 ----

  test("清扫：4xx 坏件进 dead-letter 并继续扫下一桶", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    // 两轮对话直发失败落盘（同身份同批）。
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_r1a", parentID: "msg_ru1", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
      await store.ingest(assistantUpdated({ messageID: "msg_r1b", parentID: "msg_ru2", completedMs: 3000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(2);
    // 清扫：首桶 400（坏件）→ 隔离；次轮同批若再 400 则整批隔离。
    // 同身份同批一次 POST：返回 400 即整批 2 件进 dead-letter。
    const badMock = mockFetch(() => new Response("bad schema", { status: 400 }));
    try {
      await store.sweep();
    } finally {
      badMock.restore();
    }
    expect(badMock.calls).toHaveLength(1);
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
    const deadDir = join(outboxDir, ".dead-letter");
    expect(readdirSync(deadDir).filter((n) => n.endsWith(".json")).sort()).toEqual(
      ["evt_msg_ru1.json", "evt_msg_ru2.json"].sort(),
    );
  });

  test("清扫 429 保留重试（不进 dead-letter），恢复后可补发", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_r429", parentID: "msg_ru429", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMock.restore();
    }
    const limitedMock = mockFetch(() => new Response("limited", { status: 429 }));
    try {
      await store.sweep();
    } finally {
      limitedMock.restore();
    }
    expect(limitedMock.calls).toHaveLength(1);
    // 429 可恢复：保留在 outbox（不进 dead-letter），下一轮可重试。
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_ru429.json"]);
    const deadDir429 = join(outboxDir, ".dead-letter");
    const deadFiles429 = existsSync(deadDir429) ? readdirSync(deadDir429).filter((n) => n.endsWith(".json")) : [];
    expect(deadFiles429).toHaveLength(0);
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
    } finally {
      okMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });

  test("清扫 5xx 保留重试并停止本轮（下一轮可重试）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_r5", parentID: "msg_ru5", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMock.restore();
    }
    const retryMock = mockFetch(() => new Response("busy", { status: 503 }));
    try {
      await store.sweep();
    } finally {
      retryMock.restore();
    }
    expect(retryMock.calls).toHaveLength(1);
    // 5xx 保留在 outbox（不进 dead-letter），恢复后可补发。
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_ru5.json"]);
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
    } finally {
      okMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });

  test("直发 HTTP 200 装业务码 401：判未成功并落盘（凭据恢复后清扫补投成功）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report", MW_REPORT_TRACE: "true" });
    const { store, outboxDir } = makeStore(env);
    // 凭据空窗：平台回 HTTP 200 + code 401（实测「暂未登录或token已经过期」）。
    const expiredMock = mockFetch(() => businessFailureResponse(401));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_b401", parentID: "msg_ru401", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      expiredMock.restore();
    }
    // 关键回归：这条事件必须留在 outbox，而不是被当成功原地丢掉。
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_ru401.json"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const logged = readTraceLines(env);
    const warnLine = logged.find((entry) => entry.stage === "direct-send");
    expect(String(warnLine?.message)).toContain("non-success (business 401)");
    const postLine = logged.find((entry) => entry.stage === "trace" && entry.action === "post");
    expect(postLine?.status).toBe(200);
    expect(postLine?.code).toBe(401);
    expect(postLine?.outcome).toBe("retryable");
    // 凭据恢复后清扫补投（平台回真成功）→ 文件删除。
    const okMock = mockFetch(() => okResponse("msg_ru401"));
    try {
      await store.sweep();
    } finally {
      okMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });

  test("清扫 HTTP 200 装业务码 401：保留重试，不进 dead-letter", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_s401", parentID: "msg_su401", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMock.restore();
    }
    const expiredMock = mockFetch(() => businessFailureResponse(403));
    try {
      await store.sweep();
    } finally {
      expiredMock.restore();
    }
    expect(expiredMock.calls).toHaveLength(1);
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_su401.json"]);
    const deadDir = join(outboxDir, ".dead-letter");
    expect(existsSync(deadDir) ? readdirSync(deadDir) : []).toHaveLength(0);
    const okMock = mockFetch(() => okResponse("msg_su401"));
    try {
      await store.sweep();
    } finally {
      okMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });

  test("清扫 HTTP 200 装业务码 400：判永久无效，进 dead-letter", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_b400", parentID: "msg_bu400", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      failMock.restore();
    }
    const badMock = mockFetch(() => businessFailureResponse(400, "报文格式非法"));
    try {
      await store.sweep();
    } finally {
      badMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
    const deadDir = join(outboxDir, ".dead-letter");
    expect(readdirSync(deadDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_bu400.json"]);
  });

  test("2xx 但取不到业务码（网关兜底页/空体）：判未确认，落盘重试", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store, outboxDir } = makeStore(env);
    // 网关对未知路径回退门户 index.html 的形态：HTTP 200 + HTML，没有点名称不上入库。
    const htmlMock = mockFetch(
      () => new Response("<!doctype html><html><body>portal</body></html>", { status: 200 }),
    );
    try {
      await store.ingest(assistantUpdated({ messageID: "msg_html", parentID: "msg_ruhtml", completedMs: 2000 }));
      await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
    } finally {
      htmlMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_ruhtml.json"]);
    // 空体 2xx 同理：不落盘就当成功会丢事件。
    const emptyMock = mockFetch(() => new Response(null, { status: 204 }));
    try {
      await store.sweep();
    } finally {
      emptyMock.restore();
    }
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toEqual(["evt_msg_ruhtml.json"]);
  });

  test("空闲释放后 parentID 晚到仍补发带父 active（元数据分存 activeParentSent）", async () => {
    const env = makeEnv({ MW_REPORT_SESSION_IDLE_EVICT_MS: "1" });
    const { store, outboxDir } = makeStore(env);
    // 主会话口径创建（无 parent）：active 已发，activeParentSent=false。
    await store.ingest(sessionCreated(CHILD));
    const firstPayload = readOutbox(outboxDir)[0]?.batchEventList[0]?.batchSessionList?.[0];
    expect(firstPayload && "parentSessionId" in firstPayload).toBe(false);
    // 空闲释放（内存清空，仅元数据缓存留存）。
    await new Promise((resolve) => setTimeout(resolve, 15));
    await store.sweep();
    // parentID 晚到：重建累加器必须记得「active 发过但没带父」，补发一次。
    await store.ingest({
      type: "session.updated",
      properties: {
        info: { id: CHILD, projectID: "proj", directory: WS, title: `会话 ${CHILD}`, version: "1", time: { created: 1000, updated: 2000 }, parentID: "ses_parent_real" },
      },
    });
    const payloads = readOutbox(outboxDir)
      .map((r) => r.batchEventList[0]?.batchSessionList?.[0])
      .filter((payload) => payload?.sessionId === CHILD);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.parentSessionId).toBe("ses_parent_real");
  });

  test("清扫与 ingest 串行（同轮不双 POST）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" });
    const { store } = makeStore(env);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const mock = mockFetch(() => gate.then(() => okResponse()) as unknown as Response);
    try {
      // ingest 的直发挂起时调 sweep：sweep 必须排队等 ingest 完成，
      // 同一轮只 POST 一次。
      const ingestPromise = store.ingest(sessionCreated(MAIN));
      const sweepPromise = store.sweep();
      release();
      await Promise.all([ingestPromise, sweepPromise]);
      expect(mock.calls).toHaveLength(1);
    } finally {
      mock.restore();
    }
  });

  test("清扫取批按 mtime 排序（created 先于 close 发）", async () => {
    const env = makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report", MW_REPORT_BATCH_SIZE: "1" });
    const { store, outboxDir } = makeStore(env);
    const failMock = mockFetch(() => new Response("boom", { status: 503 }));
    try {
      await store.ingest(sessionCreated(MAIN));
      await Bun.sleep(15); // mtime 序可辨：created 早于 close（真实因果序）
      await store.ingest({
        type: "session.deleted",
        properties: { info: { id: MAIN, projectID: "proj", directory: WS, title: `会话 ${MAIN}`, version: "1", time: { created: 1, updated: 1 } } },
      });
    } finally {
      failMock.restore();
    }
    // 字典序下 close 在前（cl < cr）：evt_ses_main_close.json < evt_ses_main_created.json。
    // 按文件名字典序取批会先发 close；mtime 排序恒按因果序先发 created。
    const names = readdirSync(outboxDir).filter((n) => n.endsWith(".json")).sort();
    expect(names).toEqual([`evt_${MAIN}_close.json`, `evt_${MAIN}_created.json`]);
    const order: string[] = [];
    const orderMock = mockFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as ReportRequest;
      order.push(String(body.batchEventList[0]?.eventType));
      return okResponse();
    });
    try {
      await store.sweep();
    } finally {
      orderMock.restore();
    }
    expect(order).toEqual(["SESSION_EVENT", "SESSION_EVENT"]);
    const statuses = orderMock.calls.map((call) => {
      const body = JSON.parse(String(call.init?.body)) as ReportRequest;
      return String(body.batchEventList[0]?.batchSessionList?.[0]?.sessionStatus);
    });
    expect(statuses).toEqual(["active", "close"]);
    expect(readdirSync(outboxDir).filter((n) => n.endsWith(".json"))).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * 会话属主门控与投递幂等（report-marks）
 * ------------------------------------------------------------------ */

describe("mobilework-reporting-core > 会话属主与投递幂等", () => {
  /** 宿主声明「会话执行在 worker」的引擎环境（桌面拉 mobile-coder 引擎时注入）。 */
  const workerEngineEnv = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv =>
    makeEnv({
      MOBILEWORK_ENGINE_SESSION_WORKERS: "1",
      MW_REPORT_ENDPOINT: "https://cmcc.example/report",
      ...overrides,
    });

  function ownerStore(env: NodeJS.ProcessEnv, sessionWorker: boolean) {
    const outboxDir = mkdtempSync(join(tmpdir(), "mw-report-outbox-"));
    const store = createReporterStore({
      config: loadReportingConfig(env),
      workspaceDir: WS,
      outboxDir,
      sessionWorker,
    });
    return { store, outboxDir };
  }

  async function ingestOneTurn(store: ReturnType<typeof createReporterStore>): Promise<void> {
    await store.ingest(sessionCreated(MAIN));
    await store.ingest(userUpdated({ createdMs: 1500 }));
    await store.ingest(textPart(MAIN, USER, "part_u1", "你是谁"));
    await store.ingest(assistantUpdated({ completedMs: 2000 }));
    await store.ingest({ type: "session.idle", properties: { sessionID: MAIN } });
  }

  /** 已投出请求里的事件类型（按发生顺序）。 */
  function postedEventTypes(fetchMock: {
    calls: { url: string; init: RequestInit | undefined }[];
  }): string[] {
    return fetchMock.calls.map((call) => {
      const body = JSON.parse(String(call.init?.body)) as ReportRequest;
      return String(body.batchEventList[0]?.eventType);
    });
  }

  test("worker 与宿主声明判据：argv 标记 / 声明 + 多进程未回退", () => {
    expect(isSessionWorkerProcess(["bun", "worker-entry-ndjson.ts", "__session-worker"])).toBe(true);
    expect(isSessionWorkerProcess(["bun", "serve.ts", "serve"])).toBe(false);
    expect(engineRunsSessionsInWorkers({ MOBILEWORK_ENGINE_SESSION_WORKERS: "1" })).toBe(true);
    expect(
      engineRunsSessionsInWorkers({
        MOBILEWORK_ENGINE_SESSION_WORKERS: "1",
        MULTI_PROCESS_ENABLED: "false",
      }),
    ).toBe(false);
    expect(engineRunsSessionsInWorkers({})).toBe(false);
  });

  test("宿主声明会话在 worker：主进程副本只镜像，不发送也不落盘", async () => {
    const fetchMock = mockFetch(() => okResponse());
    try {
      const { store, outboxDir } = ownerStore(workerEngineEnv(), false);
      await ingestOneTurn(store);
      expect(fetchMock.calls).toHaveLength(0);
      expect(readOutbox(outboxDir)).toHaveLength(0);
    } finally {
      fetchMock.restore();
    }
  });

  test("worker 副本在同一环境下照常发送", async () => {
    const fetchMock = mockFetch(() => okResponse());
    try {
      const { store } = ownerStore(workerEngineEnv(), true);
      await ingestOneTurn(store);
      // 非占位标题：第二条 active 与第一条同载荷，被幂等跳过；剩会话事件 + 对话事件各一条。
      expect(postedEventTypes(fetchMock)).toEqual(["SESSION_EVENT", "CONVERSATION_EVENT"]);
    } finally {
      fetchMock.restore();
    }
  });

  test("无宿主声明（旧引擎/单进程）：主进程就是执行者，照常发送", async () => {
    const fetchMock = mockFetch(() => okResponse());
    try {
      const { store } = ownerStore(
        makeEnv({ MW_REPORT_ENDPOINT: "https://cmcc.example/report" }),
        false,
      );
      await ingestOneTurn(store);
      expect(postedEventTypes(fetchMock)).toEqual(["SESSION_EVENT", "CONVERSATION_EVENT"]);
    } finally {
      fetchMock.restore();
    }
  });

  test("多进程被显式回退：宿主声明失效，主进程照常发送", async () => {
    const fetchMock = mockFetch(() => okResponse());
    try {
      const { store } = ownerStore(workerEngineEnv({ MULTI_PROCESS_ENABLED: "false" }), false);
      await ingestOneTurn(store);
      expect(postedEventTypes(fetchMock)).toEqual(["SESSION_EVENT", "CONVERSATION_EVENT"]);
    } finally {
      fetchMock.restore();
    }
  });

  test("跨副本幂等：同载荷只投一份，载荷不同照发", async () => {
    const env = workerEngineEnv();
    const fetchMock = mockFetch(() => okResponse());
    const placeholderCreated = (): Event => {
      const created = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
      // title agent 未产出时的真实指纹：占位标题 ⇒ active 走默认名 → 预览名。
      created.properties.info.title = "New session - 2026-09-03T02:05:22.107Z";
      return created;
    };
    try {
      const first = ownerStore(env, true);
      await first.store.ingest(placeholderCreated());
      await first.store.ingest(userUpdated({ createdMs: 1500 }));
      await first.store.ingest(textPart(MAIN, USER, "part_u1", "你是谁"));
      // 两条 active 载荷不同（默认名 → 预览名）：各投一份。
      expect(fetchMock.calls).toHaveLength(2);

      // 第二份副本（同机另一目录副本 / 重启后重建）：同一序列、同载荷 → 全跳。
      const second = ownerStore(env, true);
      await second.store.ingest(placeholderCreated());
      await second.store.ingest(userUpdated({ createdMs: 1500 }));
      await second.store.ingest(textPart(MAIN, USER, "part_u1", "你是谁"));
      expect(fetchMock.calls).toHaveLength(2);

      // 载荷变化（真实标题）＝ 新交付：照发。
      const third = ownerStore(env, true);
      const titled = sessionCreated(MAIN) as Extract<Event, { type: "session.created" }>;
      titled.properties.info.title = "真实标题";
      await third.store.ingest(titled);
      expect(fetchMock.calls).toHaveLength(3);
    } finally {
      fetchMock.restore();
    }
  });

  test("认领语义：自己续投、他人新鲜认领让位、超龄残件接管、done 后一律跳过", async () => {
    const env = makeEnv();
    const markDir = reportingMarkDir(env);
    const key = `evt_${MAIN}_created`;
    expect(await claimDelivery(markDir, key, "aaaa1111")).toBe("claimed");
    // 同进程再次认领＝直发失败后的补投：续投，不按「他人投递」让位。
    expect(await claimDelivery(markDir, key, "aaaa1111")).toBe("claimed");
    const claimPath = join(markDir, `${key}.aaaa1111.claim`);
    writeFileSync(claimPath, JSON.stringify({ pid: 999_999 }));
    expect(await claimDelivery(markDir, key, "aaaa1111")).toBe("inflight");
    const past = new Date(Date.now() - 10 * 60_000);
    utimesSync(claimPath, past, past);
    expect(await claimDelivery(markDir, key, "aaaa1111")).toBe("claimed");
    await markDeliveryDone(markDir, key, "aaaa1111");
    expect(await claimDelivery(markDir, key, "aaaa1111")).toBe("delivered");
  });

  test("补投成功写 done：同载荷的后续副本不再发送", async () => {
    const env = workerEngineEnv();
    const failMock = mockFetch(() => new Response("server down", { status: 503 }));
    const first = ownerStore(env, true);
    try {
      await first.store.ingest(sessionCreated(MAIN));
      expect(readOutbox(first.outboxDir)).toHaveLength(1);
    } finally {
      failMock.restore();
    }
    const okMock = mockFetch(() => okResponse());
    try {
      await first.store.sweep();
      expect(okMock.calls).toHaveLength(1);
      expect(readOutbox(first.outboxDir)).toHaveLength(0);
      const second = ownerStore(env, true);
      await second.store.ingest(sessionCreated(MAIN));
      expect(okMock.calls).toHaveLength(1);
    } finally {
      okMock.restore();
    }
  });

  test("落盘件已有 done 标记：补投只删文件、不发请求", async () => {
    const env = workerEngineEnv();
    const failMock = mockFetch(() => new Response("server down", { status: 503 }));
    const { store, outboxDir } = ownerStore(env, true);
    await store.ingest(sessionCreated(MAIN));
    failMock.restore();
    const parked = readOutbox(outboxDir)[0]!;
    const item = parked.batchEventList[0]!;
    await markDeliveryDone(reportingMarkDir(env), `evt_${MAIN}_created`, payloadDigest(item));
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
      expect(okMock.calls).toHaveLength(0);
      expect(readOutbox(outboxDir)).toHaveLength(0);
    } finally {
      okMock.restore();
    }
  });

  test("清扫遇他人新鲜认领：不发请求、保留落盘件，本轮立即收工（不空转）", async () => {
    const env = workerEngineEnv();
    const failMock = mockFetch(() => new Response("server down", { status: 503 }));
    const { store, outboxDir } = ownerStore(env, true);
    await store.ingest(sessionCreated(MAIN));
    failMock.restore();
    const key = `evt_${MAIN}_created`;
    const digest = payloadDigest(readOutbox(outboxDir)[0]!.batchEventList[0]!);
    // 模拟「另一进程刚认领、正在投递」：认领文件属于别的 pid 且新鲜。
    // 本用例挂住即失败——清扫若重读同一批落盘件就永远出不来。
    const markDir = reportingMarkDir(env);
    mkdirSync(markDir, { recursive: true });
    writeFileSync(join(markDir, `${key}.${digest}.claim`), JSON.stringify({ pid: 999_999 }));
    const okMock = mockFetch(() => okResponse());
    try {
      await store.sweep();
      expect(okMock.calls).toHaveLength(0);
      expect(readOutbox(outboxDir)).toHaveLength(1);
    } finally {
      okMock.restore();
    }
  });

  test("标记回收：超龄删除、保留期内保留", async () => {
    const env = makeEnv();
    const markDir = reportingMarkDir(env);
    await markDeliveryDone(markDir, "evt_old_created", "aaaa1111");
    await markDeliveryDone(markDir, "evt_new_created", "bbbb2222");
    const stalePath = join(markDir, "evt_old_created.aaaa1111.done");
    const past = new Date(Date.now() - REPORT_MARK_TTL_MS - 60_000);
    utimesSync(stalePath, past, past);
    await cleanupReportMarks(env, Date.now());
    expect(existsSync(stalePath)).toBe(false);
    expect(existsSync(join(markDir, "evt_new_created.bbbb2222.done"))).toBe(true);
  });
});

describe("mobilework-reporting-core > 清扫定时器生命周期（dispose）", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** trace 里 sweep-done 行数：定时器节拍的可观测口径（每轮清扫收尾恰好一行）。 */
  function countSweepDone(env: NodeJS.ProcessEnv): number {
    return readTraceLines(env).filter((entry) => entry.action === "sweep-done").length;
  }

  /** 定时器测试公共 env：trace 开 + 配地址（空 outbox 时清扫零请求）+ 20ms 节拍。 */
  function timerEnv(): NodeJS.ProcessEnv {
    return makeEnv({
      MW_REPORT_TRACE: "true",
      MW_REPORT_ENDPOINT: "https://cmcc.example/report",
      MW_REPORT_FLUSH_INTERVAL_MS: "20",
    });
  }

  test("dispose 停止清扫定时器：sweep-done 行不再随时间增长", async () => {
    const env = timerEnv();
    const { store } = makeStore(env);
    await sleep(200);
    await store.dispose();
    const settled = countSweepDone(env);
    // dispose 前定时器确实在跑（防止节拍没生效导致断言空转）。
    expect(settled).toBeGreaterThanOrEqual(1);
    await sleep(200);
    expect(countSweepDone(env)).toBe(settled);
  }, 10_000);

  test("dispose 排空在途 ingest：dispose 与 ingest 并发时事件仍完整落盘", async () => {
    // 无地址模式：组装只落盘，不发请求，排空语义以 outbox 文件为证。
    const { store, outboxDir } = makeStore(makeEnv());
    const pending = store.ingest(sessionCreated(MAIN));
    await store.dispose();
    await pending;
    expect(readOutbox(outboxDir)).toHaveLength(1);
  });

  test("dispose 后 ingest 不再受理，重复 dispose 幂等", async () => {
    const { store, outboxDir } = makeStore(makeEnv());
    await store.dispose();
    await store.dispose();
    await store.ingest(sessionCreated(MAIN));
    expect(readOutbox(outboxDir)).toHaveLength(0);
  });

  test("插件装配返回 dispose 钩子：调用后定时器停止", async () => {
    const home = mkdtempSync(join(tmpdir(), "mw-report-plugin-home-"));
    const saved = new Map<string, string | undefined>();
    const overrides: Record<string, string> = {
      MW_REPORT_PLUGIN_ENABLED: "true",
      MW_REPORT_TRACE: "true",
      MW_REPORT_ENDPOINT: "https://cmcc.example/report",
      MW_REPORT_FLUSH_INTERVAL_MS: "20",
      HOME: home,
      MOBILEWORK_CURRENT_ACCOUNT_PATH: join(home, "absent-account.json"),
      MOBILEWORK_SESSION_PATH: join(home, "absent-session.json"),
    };
    for (const [key, value] of Object.entries(overrides)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    try {
      const pluginEnv = { HOME: home } as NodeJS.ProcessEnv;
      // 插件装配走真实路径推导（outboxDir 不可注入）：预建 outbox 目录，
      // 否则 drainOutbox 首句 readdir 抛 ENOENT（库内缺陷四，另行立项），
      // sweep-done 收尾行不会输出。
      mkdirSync(resolveOutboxDir(process.env, WS), { recursive: true });
      const hooks = await createMobileworkReportingPlugin()({ directory: WS });
      expect(typeof hooks.dispose).toBe("function");
      await sleep(200);
      await hooks.dispose?.();
      const settled = countSweepDone(pluginEnv);
      expect(settled).toBeGreaterThanOrEqual(1);
      await sleep(200);
      expect(countSweepDone(pluginEnv)).toBe(settled);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(home, { recursive: true, force: true });
    }
  }, 10_000);
});
