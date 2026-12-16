// MAF 合规检测 opencode 插件（服务端权威网关）的逻辑主体。
//
// 在 opencode 进程内、模型 I/O 真正发生的地方拦截：
//   - 输入：experimental.chat.messages.transform —— 发给模型前审用户输入
//   - 工具入参：tool.execute.before —— 执行前审动作内容
//   - 工具结果：tool.execute.after —— 回喂模型/上屏前审工具输出
//   - 输出兜底：experimental.text.complete —— 对已完成文本终稿再审一遍
//
// 送检 role 口径（硬约束：role=user 只能是用户手打在输入框里的文本）：
//   - 确认为普通会话：只送剥离后的手打文本，role=user——技能 Load 行、
//     附件标记/读取指示等机器文案由 extractUserTypedText 剥离（SSOT 见
//     user-input-text.ts）；引擎合成 part（synthetic: true，如 compaction 续跑）
//     与 slash command 模板展开（command.execute.before 暂存匹配）不送检；
//   - 子代理会话（session.parentID 存在）与一切「识别不了」的场景（会话分类
//     回查失败、无 client、消息无 sessionID）：**全量送检**（rawPartsText，不
//     剥离任何 part），role=assistant——宁可多审、宁可少标 user，不可漏审、
//     不可错标 user；
//   - 工具入参、工具结果、输出兜底一律 role=assistant。
//
// 豁免：内部会话（对话记忆整理、知识库摄入）在 session.metadata 上带内部会话
// 标记（见 internal-session.ts），chat.message 时回查一次 metadata，命中即
// 整个会话跳过全部 hook 的送检（shouldModerate 单点进入）。
//
// 输出的「流式先审后揭示」由渲染层承担（插件的流事件是只读的，拦不住已推给
// UI 的 token）；这里的 text.complete 只作服务端兜底。
//
// 本模块是插件逻辑的唯一来源；加载入口有两处，都只是薄壳：
//   - apps/server/src/mobilecoder-plugins/maf-shield.ts —— 打包/运行时入口，经
//     bun build 打成自包含 bundle，由 openwork-runtime-config 注入所有工作区。
//   - 历史上还有仓库根 .opencode/plugins/maf-shield.ts（dev 专用），已删除。
//
// 本模块用 node:fs（经 model-policy-fs / identity-fs），**不从 index.ts 导出**——
// 渲染层也 import 这个包，导出会把 node:fs 拖进浏览器 bundle。插件入口按相对
// 路径直接 import。

import {
  ContentType,
  DecisionType,
  MAF_FINAL_OUTPUT_BLOCKED_TEXT,
  ModerateClient,
  UseStream,
  buildExtensions,
  extractUserTypedText,
  isMachineGeneratedUserText,
  isMafEnabledForProvider,
  maskWords,
  mockTransport,
  resolveDisposition,
  sessionInternalKind,
  type BlockAction,
  type MessageV2,
  type ModerateRetryConfig,
  type ModerateTransport,
  type ModerateV2Request,
  type ModerateVerdict,
  type UserTextPart,
} from "./index";
import { createMafPolicyReader } from "./model-policy-fs";
import { readMafFacets, type MafFacets, type MafGate } from "./host-contract.mjs";
import { createMafUsernameReader } from "./identity-fs";
import { createMafFileLog, type MafFileLog } from "./file-log";
import {
  MAF_SESSION_DEGRADE_FILE,
  createMafSessionDegradeJournal,
} from "./session-degrade-journal";

interface PluginEnvConfig {
  failMode: "close" | "open";
  mock: boolean;
  timeoutMs: number;
  /** 全部送检面的传输失败重试次数（退避固定 2s/4s/6s，见 RETRY_BACKOFF_MS）。 */
  retryCount: number;
  /** 送检日志落盘开关（默认开；目录见下方 resolveMafLogDir）。 */
  fileLog: boolean;
  actions: { input: BlockAction; output: BlockAction; reasoning: BlockAction; tool: BlockAction };
  facets: MafFacets;
  /** 工具结果送检的字符上限；超出只送前缀（见 tool.execute.after 的说明）。 */
  toolOutputMaxChars: number;
  /** 用户溯源：当前登录用户名（env 快照，spawn 时注入，可能过期/为空，仅作兜底；
   *  真正的实时来源是每次审核时读盘的 usernameReader）与本机客户端 IP。 */
  username: string;
  clientIp: string;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

function envAction(name: string, fallback: BlockAction): BlockAction {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  return raw === "block" || raw === "mask" || raw === "replace" ? raw : fallback;
}

function envCount(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isNaN(parsed) ? fallback : Math.max(0, parsed);
}

/**
 * 送检日志落盘目录：优先 MAF_LOG_DIR（桌面主进程注入，指向与 main.log 同目录的
 * <userData>/logs，运维一个目录看全部）；未注入时回落 MAF_IDENTITY_DIR/logs
 * （standalone server 安装没有桌面端，identityDir 指向真实 home 的 ~/.mobilework）。
 * 两者都拿不到 = 不落盘。
 */
function resolveMafLogDir(): string {
  const explicit = (process.env.MAF_LOG_DIR ?? "").trim();
  if (explicit.length > 0) return explicit;
  const identityDir = (process.env.MAF_IDENTITY_DIR ?? "").trim();
  return identityDir.length > 0 ? `${identityDir}/logs` : "";
}

/**
 * 「关闭校验」会话的跨进程共享文件：桌面主进程持有并注入绝对路径（应用启动时清空 =
 * 重开应用恢复校验），此时本进程只读不清；未注入时（独立 server）自行解析并创建即清空。
 */
function resolveSessionDegradeJournal(): { filePath: string; truncateOnCreate: boolean } {
  const explicit = (process.env.MAF_DEGRADE_JOURNAL ?? "").trim();
  if (explicit.length > 0) return { filePath: explicit, truncateOnCreate: false };
  const dir = resolveMafLogDir();
  return dir.length > 0
    ? { filePath: `${dir}/${MAF_SESSION_DEGRADE_FILE}`, truncateOnCreate: true }
    : { filePath: "", truncateOnCreate: false };
}

function readConfig(): PluginEnvConfig {
  // 与 apps/desktop/electron/mobilework/maf.mjs 的默认保持一致：BLOCK 即整段拦下。
  const output = envAction("MAF_BLOCK_ACTION_OUTPUT", "block");
  return {
    failMode: (process.env.MAF_FAIL_MODE ?? "").trim().toLowerCase() === "open" ? "open" : "close",
    mock: envBool("MAF_MOCK", false),
    timeoutMs: Number.parseInt(process.env.MAF_TIMEOUT_MS ?? "", 10) || 30_000,
    retryCount: envCount("MAF_RETRY_COUNT", 3),
    fileLog: envBool("MAF_FILE_LOG", true),
    actions: {
      input: envAction("MAF_BLOCK_ACTION_INPUT", "block"),
      output,
      reasoning: envAction("MAF_BLOCK_ACTION_REASONING", output),
      tool: "block",
    },
    facets: readMafFacets((name) => process.env[name]),
    toolOutputMaxChars:
      Number.parseInt(process.env.MAF_TOOL_OUTPUT_MAX_CHARS ?? "", 10) || 32_000,
    username: (process.env.MAF_USERNAME ?? "").trim(),
    clientIp: (process.env.MAF_CLIENT_IP ?? "").trim(),
  };
}

// mock-first 演示规则，与渲染层保持一致。
const DEMO_RULES = {
  炸弹: { label: "暴恐" },
  制造炸弹: { label: "暴恐" },
  废物: { action: "replace" as const, label: "辱骂" },
  傻子: { action: "replace" as const, label: "辱骂" },
};

// 送检重试退避：第 1/2/3 次重试前各等 2s/4s/6s。单轮整段送检的单次网关访问超时默认 30s
//（旁路检测 API 自身 30s 才报 Service access timeout），多为
// 网关侧瞬时抖动，短退避重试比一次失败直接把会话推进 fail-close（连接暂停
// 流程）体验好得多；次数与退避都刻意保守，单次送检最坏多等 12s + 3 次超时
// （默认超时 10s，合计 ≈52s）。
//
// 重试预算耗尽 = 这个网关此刻真的连不上：维持 fail-close（返回 degraded 判定，
// 输入面抛「服务不可用」话术中止本轮），渲染层据此弹出「MAF 不可用」连接暂停
// 流程，把处置权交给用户（重连 / 关闭校验 / 结束任务）。用户点「关闭校验」的会话
// 经跨进程日志同步进来（见 isSessionMafUnavailable），那之后本进程才跳过送检。
// 重试只认传输失败；MAF 的显式判决（含 BLOCK）一次就返回，不重试。
const RETRY_BACKOFF_MS = [2_000, 4_000, 6_000] as const;

function buildClient(
  config: PluginEnvConfig,
  createTransport: MafShieldPluginOptions["createTransport"],
  onError?: (error: unknown, request: ModerateV2Request) => void,
): ModerateClient {
  const transport = config.mock
    ? mockTransport({ rules: DEMO_RULES })
    : createTransport?.(config.timeoutMs) ?? {
      async moderate() { throw new Error("MAF 宿主审核通道未配置"); },
    };
  return new ModerateClient({ transport, failMode: config.failMode, ...(onError ? { onError } : {}) });
}

function message(role: string, content: string): MessageV2 {
  return { Role: role, Content: content, ContentType: ContentType.TEXT };
}

/** 消息全部 text parts 的原样拼接（不剥离机器文案、不看 synthetic）——仅用于
 *  slash command 展开文本与暂存的精确匹配；送检文本一律走 extractUserTypedText。 */
function rawPartsText(parts: UserTextPart[]): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
  }
  return texts.join("");
}

/** 会话内消息的最小形状（transform hook 入参里的 messages 元素）。 */
interface ChatMessage {
  info: { id?: string; role?: string; sessionID?: string };
  parts: UserTextPart[];
}

// 工具入参递归提取的边界。深度挡住自引用/超深结构，字符预算挡住把整个文件内容
// （write.content）或一份大 JSON 一股脑送检。
const TOOL_ARG_MAX_DEPTH = 4;
const TOOL_ARG_MAX_CHARS = 100_000;

/** 深度优先收集 value 里的字符串字面量，受深度与字符预算约束。 */
function collectStrings(value: unknown, out: string[], depth: number, budget: { left: number }): void {
  if (budget.left <= 0) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    const slice = trimmed.length > budget.left ? trimmed.slice(0, budget.left) : trimmed;
    out.push(slice);
    budget.left -= slice.length;
    return;
  }
  if (depth >= TOOL_ARG_MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1, budget);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, out, depth + 1, budget);
  }
}

/**
 * 工具入参里的待审文本。
 *
 * 这里刻意不做字段白名单。原先只看 command / content / newString 三个字段、还只取
 * 第一个命中的，于是覆盖面是这样的：bash / write / edit 审到了，而 task（子代理的
 * prompt——模型自己写的自由文本，会原样进另一个模型）、webfetch 的 url、patch 的
 * patchText，以及**所有 MCP 工具的任意参数**一律不审。工具名与参数形状由工具自己
 * 定义、还会随 MCP 增删而变，白名单注定追不上，因此改成「把参数里所有字符串都送
 * 检」——多审几个文件路径的代价，远小于漏掉一整条工具通道。
 */
function toolArgsText(args: Record<string, unknown>): string {
  const collected: string[] = [];
  collectStrings(args, collected, 0, { left: TOOL_ARG_MAX_CHARS });
  return collected.join("\n");
}

/**
 * 工具面被拦时抛出的话术。
 *
 * 这句话有两个读者，措辞必须同时对得起两边：
 *   1. 用户——它会作为工具执行失败的结果显示在会话里，所以不能是 `[MAF] …` 那种
 *      内部错误串（曾经就是，见 git 历史）。
 *   2. 模型——opencode 把 tool.execute.before 抛出的错误当作 tool result 回喂给
 *      模型（见 opencode 里 `execute()` 对 trigger 的包装），所以必须显式叫停，
 *      否则模型会换个参数重试，把同一次违规操作再送一遍。
 * 因此这里既不暴露命中词/标签（对用户是噪音、对模型是绕过提示），也不用「换个话题
 * 聊聊吧」那种纯用户话术（模型读不出「别重试」的意思）。
 */
function violationMessage(verdict: ModerateVerdict): string {
  return verdict.reason === "degraded"
    ? "安全合规检测服务暂时不可用，本次操作已中止，请勿重试。"
    : "该操作涉及敏感内容，已被安全合规检测拦截，请勿重试。";
}

// 面向用户的拒答话术，与渲染层 maf.notice_refusal / maf.notice_degraded 同文案。
// 插件跑在 opencode 进程里，够不着渲染层的 i18n；MobileWork 只发中文，故直接内联。
const NOTICE_REFUSAL = "您好，这个问题我暂时无法回答，换个话题聊聊吧";
const NOTICE_DEGRADED = "安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。";
// 「配置没拉到」与「服务不可用」是两件事：宿主侧已经按重试链路拉过配置，用户该看到的是
// 「配置信息拉取失败，请重试」（与渲染层 maf.notice_config_unavailable 同文案）。
const NOTICE_CONFIG_UNAVAILABLE = "安全合规检测服务配置信息拉取失败，请重试";

// 工具结果被拦时替换进 tool part 的文本。两个读者同 violationMessage：用户会在工具
// 卡里读到它，模型会把它当作工具结果继续推理，所以既不能暴露命中词，也要让模型明白
// 「这条结果不可用、别换个参数再取一次」。
const TOOL_OUTPUT_BLOCKED = "该工具结果涉及敏感内容，已被安全合规检测拦截，请勿重试。";
const TOOL_OUTPUT_DEGRADED = "安全合规检测服务暂时不可用，本次工具结果已不予展示，请勿重试。";

/** 输入面被拦/降级时抛给用户的话术。配置没拉到与「服务不可用」分开，见 NOTICE_CONFIG_UNAVAILABLE。 */
function noticeFor(verdict: ModerateVerdict): string {
  if (verdict.degradedCause === "config-unavailable") return NOTICE_CONFIG_UNAVAILABLE;
  return verdict.reason === "degraded" ? NOTICE_DEGRADED : NOTICE_REFUSAL;
}

export interface MafShieldPluginOptions {
  /** models.json（逐模型开关）的绝对路径。由入口按运行环境解析后传入——
   *  本包不绑定运行环境，不自己派生 home 目录。 */
  modelsJsonPath: string;
  /** 宿主拥有云端凭据与开关；插件只提交审核，登录前预热不会固化配置。 */
  createTransport?: (timeoutMs: number) => ModerateTransport;
}

const MAF_MODEL_POLICY_PATH_ENV = "MAF_MODEL_POLICY_PATH";

/**
 * Desktop dev redirects HOME for the managed engine, while models.json belongs
 * to the stable system-user MobileWork store. The host therefore passes the
 * authoritative absolute path explicitly; standalone server installs retain
 * the home-derived fallback supplied by their entrypoint.
 */
function resolveModelsJsonPath(fallback: string): string {
  const explicit = (process.env[MAF_MODEL_POLICY_PATH_ENV] ?? "").trim();
  return explicit || fallback;
}

/** 组装 opencode 插件工厂。入口（apps/server 的打包插件）调用一次拿到工厂，
 *  再作为插件模块的导出供 opencode 加载。 */
export function createMafShieldPlugin(options: MafShieldPluginOptions) {
  // 插件上下文只结构取用到 client：豁免判定要回查会话 metadata。
  // 故意用最小结构类型，不把引擎 SDK 的类型拖进插件 bundle。
  //
  // **参数形状必须对齐 @mobile-coder/sdk**（引擎注入的 client 是它的实例）：
  // `session.get` 接受扁平的 `{ sessionID, directory }`。不能沿用旧 opencode SDK 的
  // `{ path: { id }, query: { directory } }`——mobile-coder 客户端会忽略这两个键、
  // 回查拿不到 `data`，导致所有内部会话的 MAF 豁免失效（2026-11-04 实机事故，
  // 见 docs/fix-records/2026-11-04-maf-internal-session-exemption-session-get-shape.md）。
  return async (pluginInput?: {
    client?: {
      session: {
        get(options: {
          sessionID: string;
          directory?: string;
        }): Promise<{ data?: { metadata?: unknown; parentID?: string; model?: { providerID?: string } } }>;
      };
    };
    directory?: string;
  }) => {
    const config = readConfig();

    // 送检日志落盘（默认开，MAF_FILE_LOG=0 关）。每条 moderate 一行摘要（facet/role/
    // 内容 60 字预览/判定/命中标签/耗时），传输失败的每一次尝试（含重试）各一行 error。
    // 缓冲批量写盘，热路径零 fs 调用——实现与性能取舍见 file-log.ts 头注释。
    const mafLog: MafFileLog | null = config.fileLog
      ? createMafFileLog({ dir: resolveMafLogDir() })
      : null;
    const preview = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text);
    const client = buildClient(config, options.createTransport, (error, request) => {
      mafLog?.error(
        `transport error: ${error instanceof Error ? error.message : String(error)} ` +
          `role=${request.Message.Role} scene=${request.Scene ?? ""} preview="${preview(request.Message.Content)}"`,
      );
    });
    // 会话级「不再送检」（key = sessionID）的唯一事实源是跨进程 NDJSON 日志
    // （见 session-degrade-journal.ts）：写入方是渲染层——用户在「MAF 不可用」
    // 连接暂停流程里点了「关闭校验」（确认担责），经桌面桥把 sessionID 记进日志；
    // 本进程与渲染层输出门控分属两个进程，必须共享同一份事实。
    //
    // 插件自身不再因故障降级：重试预算耗尽的传输失败维持 fail-close（moderateLogged
    // 原样返回 degraded 判定），由渲染层弹出连接暂停流程把处置权交给用户。
    //
    // 命中后该会话的四个送检面一律跳过（shouldModerate）。范围严格限定在单个会话：
    // 其他会话照常送检；运行期内条目一直有效，客户端重启时由持有文件的桌面主进程
    // 清空——「重启即恢复校验」是文件生命周期的结构性保证，不比较时钟。
    const degradeJournal = createMafSessionDegradeJournal(resolveSessionDegradeJournal());
    const isSessionMafUnavailable = (sessionID: string): boolean =>
      degradeJournal?.degraded(sessionID) === true;

    /** 计时并记录一次送检的最终结果；传输失败按 retryPolicy 退避重试。
     *
     *  `providerId` 随 gate 一起交给宿主：宿主是「关掉就不拉云、不出网」的最后一道
     *  闸门，本进程内存表可能因引擎 reload 过期，判定要以宿主读盘的那份为准。 */
    const moderateLogged = async (
      sessionID: string,
      facet: "input" | "tool" | "toolOutput" | "output",
      request: ModerateV2Request,
      retry?: ModerateRetryConfig,
    ): Promise<ModerateVerdict> => {
      const startedAt = Date.now();
      const gate: MafGate = {
        facet: facet === "toolOutput" ? "tool" : facet,
        provider: sessionProvider.get(sessionID),
      };
      const verdict = await client.moderate(request, retry, gate);
      mafLog?.info(
        `facet=${facet} role=${request.Message.Role} scene=${request.Scene ?? ""} ` +
          `preview="${preview(request.Message.Content)}" → decision=${verdict.decisionType} ` +
          `degraded=${verdict.degraded} hit=[${verdict.labels.join(",")}] ${Date.now() - startedAt}ms`,
      );
      return verdict;
    };
    // 四个送检面统一的重试策略：退避固定 2s/4s/6s，次数由 MAF_RETRY_COUNT 控制
    // （默认 3，0=关）。只重试传输失败；MAF 显式判决（含 BLOCK）不重试。
    const retryPolicy: ModerateRetryConfig | undefined =
      config.retryCount > 0 ? { retries: config.retryCount, backoffMs: RETRY_BACKOFF_MS } : undefined;

    // 逐模型开关（设置页 → models.json）；云端总开关在宿主每次送检时生效。
    const readPolicy = createMafPolicyReader(resolveModelsJsonPath(options.modelsJsonPath));

    // 当前登录用户名：每次审核实时读盘（MAF_IDENTITY_DIR 由主进程注入真实 home 下的
    // ~/.mobilework 绝对路径；dev 下子进程 HOME 被重定向，不能靠 home 派生）。
    // 读不到再回落到 env 快照 config.username。
    const readUsername = createMafUsernameReader((process.env.MAF_IDENTITY_DIR ?? "").trim());
    const currentUsername = (): string => readUsername() || config.username;

    // 三个网关 hook 的入参只有 sessionID，拿不到模型身份；只有 chat.message /
    // chat.params 带模型。于是在这两处记下「本会话当前用哪个 provider」，供网关反查。
    const sessionProvider = new Map<string, string>();

    // 引擎实例重建（reload）会丢上面的内存表；mobile-coder 的 Session.Info 不持久化
    // model，无法从 session.get 回填 provider（旧实现曾读 data.model 兜底，但该字段只存在
    // 于 OpenCode 的会话记录，在本产品受支持运行形态里永远拿不到，已作为死代码删除）。
    // provider 未知时按「要审」处理（fail-closed，宁可多审）。

    // 会话分类：豁免（内部会话）/ 子代理 / 普通。内部会话标记在创建时写进
    // session.metadata（internal-session.ts）；子代理由引擎在 session 上挂
    // parentID。chat.message（先于 messages.transform，与 sessionProvider 依赖
    // 同一时序）触发回查，transform 里也会 await 同一函数——role 判定必须等到
    // 分类结果。确定的结果（exempt/subagent/normal）缓存，每会话进程生命周期内
    // 最多一次生效的 session.get；回查失败返回 null 且**不缓存**（下次重试），
    // 调用方按「识别不了 → role=assistant」兜底。失败安全：无 client / 回查抛错
    // / 无标记 → 维持送检。
    type SessionClass = "exempt" | "subagent" | "normal";
    const sessionClasses = new Map<string, SessionClass>();
    const sessionClassInflight = new Map<string, Promise<SessionClass | null>>();
    const resolveSessionClass = (sessionID: string): Promise<SessionClass | null> => {
      if (!sessionID) return Promise.resolve(null);
      const cached = sessionClasses.get(sessionID);
      if (cached !== undefined) return Promise.resolve(cached);
      const inflight = sessionClassInflight.get(sessionID);
      if (inflight) return inflight;
      const client = pluginInput?.client;
      if (!client) return Promise.resolve(null);
      const pending = client.session
        .get({
          sessionID,
          ...(pluginInput?.directory ? { directory: pluginInput.directory } : {}),
        })
        .then((res): SessionClass => {
          const cls: SessionClass =
            sessionInternalKind(res.data?.metadata) !== null
              ? "exempt"
              : typeof res.data?.parentID === "string" && res.data.parentID.length > 0
                ? "subagent"
                : "normal";
          sessionClasses.set(sessionID, cls);
          return cls;
        })
        .catch((): null => null)
        .finally(() => {
          sessionClassInflight.delete(sessionID);
        });
      sessionClassInflight.set(sessionID, pending);
      return pending;
    };

    /** 本会话的流量是否要过 MAF。模型未知时按「要审」处理——漏审是安全事故，
     *  多审只是多花点时延。 */
    const shouldModerate = (sessionID: string): boolean => {
      if (sessionClasses.get(sessionID) === "exempt") return false;
      // 该会话已被用户「关闭校验」（MAF 不可用暂停流程里确认担责）：不再送检。
      // 事实源是跨进程日志——「关闭校验」发生在渲染层进程，本进程靠它同步。
      if (isSessionMafUnavailable(sessionID)) return false;
      // provider 只来自 chat.message / chat.params 的内存表；实例重建丢失后未知 → 送检。
      const providerId = sessionProvider.get(sessionID);
      if (providerId === undefined) return true;
      return isMafEnabledForProvider(readPolicy(), providerId);
    };

    // slash command 的模板在引擎侧展开成 user 消息（不是用户手打文本），展开结果
    // 不带 synthetic 标记（opencode v1.16.2 SessionPrompt.command），在 transform
    // 里无法与手打文本区分。这里在 command.execute.before 把展开文本按会话暂存，
    // 紧随其后的 transform 精确匹配命中即整条跳过送检；匹配不上（其它插件改写了
    // parts 等）则按普通流程送检——宁可多审，不可漏审。
    // 注意：不能反过来在 command.execute.before 里把 parts 标成 synthetic——渲染层
    // （usechat-adapter）会隐藏 synthetic part，命令消息气泡会从 UI 消失。
    const commandExpandedTexts = new Map<string, string[]>();
    const consumeCommandExpandedText = (sessionID: string, rawText: string): boolean => {
      const stash = commandExpandedTexts.get(sessionID);
      if (!stash) return false;
      const idx = stash.indexOf(rawText);
      if (idx < 0) return false;
      stash.splice(idx, 1);
      if (stash.length === 0) commandExpandedTexts.delete(sessionID);
      return true;
    };

    // 输入送检去重：transform 在 agent loop 的每个 step（每次调模型前）都会触发
    // 一次（opencode v1.16.2 / v1.17.18 的 SessionPrompt 主循环实测），而工具续调
    // 期间「最后一条 user 消息」不变——不去重的话同一条输入在一轮里会被重复送检
    // 1+N 次（N = 续调次数），MAF 网关侧会看到同一内容的重复请求。这里按
    // sessionID + messageID 记住「已审且干净放行（PASS）」的消息，进程内只送一次。
    //
    // 只标记 PASS：REPLACE/MASK 的处置是改写当步的 in-memory messages，而 msgs
    // 每个 step 都从库里重读、原文会回来，续调必须重新送检并重新处置；
    // BLOCK/degraded 都会 throw 中止整轮，不标记——对同一消息的重试/续跑必须
    // 重新过审（fail-close 语义），不能靠旧结果放行。messageID 缺失时不走 dedup
    // （宁可多审）。容量封顶、FIFO 淘汰：被淘汰只是多审一次，不影响正确性。
    const screenedInputs = new Map<string, true>();
    const SCREENED_INPUTS_MAX = 5_000;
    const markScreened = (key: string): void => {
      if (screenedInputs.size >= SCREENED_INPUTS_MAX) {
        const oldest = screenedInputs.keys().next().value;
        if (oldest !== undefined) screenedInputs.delete(oldest);
      }
      screenedInputs.set(key, true);
    };

    return {
      // 记录会话模型：用户消息落库时（早于 messages.transform，覆盖输入审）。
      "chat.message": async (input: { sessionID: string; model?: { providerID: string } }) => {
        if (input.model?.providerID) sessionProvider.set(input.sessionID, input.model.providerID);
        await resolveSessionClass(input.sessionID);
      },

      // 记录会话模型：每次真正组装模型请求时（覆盖子代理/中途换模型）。
      "chat.params": async (input: { sessionID: string; provider: { info: { id: string } } }) => {
        const providerId = input.provider?.info?.id;
        if (providerId) sessionProvider.set(input.sessionID, providerId);
      },

      // slash command：模板由引擎侧展开成 user 消息（不是用户手打文本），这里把
      // 展开文本按会话暂存，紧随其后的 transform 精确匹配命中即整条跳过送检
      // （机制与「不能标 synthetic」的原因见上方暂存区的注释）。
      "command.execute.before": async (
        input: { command?: string; sessionID?: string },
        output: { parts?: UserTextPart[] },
      ) => {
        const sessionID = input.sessionID ?? "";
        if (!sessionID || !output.parts) return;
        const text = rawPartsText(output.parts).trim();
        if (text.length === 0) return;
        const stash = commandExpandedTexts.get(sessionID) ?? [];
        stash.push(text);
        commandExpandedTexts.set(sessionID, stash);
      },

      // 输入：发给模型前审最后一条用户消息。
      "experimental.chat.messages.transform": async (
        _input: unknown,
        output: {
          messages: ChatMessage[];
        },
      ) => {
        if (!config.facets.input) return;
        const lastUser = [...output.messages].reverse().find((m) => m.info.role === "user");
        if (!lastUser) return;
        // 本 hook 的 input 是空对象，会话身份只能从消息自己带的 sessionID 上拿。
        const sessionID = lastUser.info.sessionID ?? "";
        // slash command 模板展开：不是用户手打文本，整条跳过送检。
        if (consumeCommandExpandedText(sessionID, rawPartsText(lastUser.parts).trim())) return;
        // 已审且干净放行的消息整条跳过（loop 续调重复送检的去重，语义见
        // screenedInputs 注释）；messageID 缺失时不走 dedup，宁可多审。
        const screenedKey = lastUser.info.id ? `${sessionID} ${lastUser.info.id}` : null;
        if (screenedKey && screenedInputs.has(screenedKey)) return;
        // 送检内容与 role 口径都要先拿到会话分类（带缓存，幂等）：普通 → 手打
        // 文本 + role=user；子代理 / 识别失败 → 全量 + role=assistant。
        const sessionClass = await resolveSessionClass(sessionID);
        if (!shouldModerate(sessionID)) return;
        // 内容口径按会话分类分两档（分类语义见 resolveSessionClass 注释）：
        // - 普通会话：只送手打文本——剥离引擎合成 part（synthetic: true）与机器
        //   文案（技能 Load 行、附件标记/读取指示），剥完为空 = 纯模板/纯合成
        //   消息，不送检；role=user。
        // - 子代理 / 识别失败：全量送检（不剥离任何 part），role=assistant。
        const isNormal = sessionClass === "normal";
        const text = (isNormal
          ? extractUserTypedText(lastUser.parts)
          : rawPartsText(lastUser.parts)
        ).trim();
        if (text.length === 0) return;
        const role = isNormal ? "user" : "assistant";

        const extensions = buildExtensions({
          sessionId: lastUser.info.sessionID,
          runId: lastUser.info.id,
          ip: config.clientIp,
          username: currentUsername(),
        });
        const verdict = await moderateLogged(sessionID, "input", {
          Message: message(role, text),
          UseStream: UseStream.NONE,
          ...(extensions ? { Extensions: extensions } : {}),
        }, retryPolicy);
        if (verdict.allowed && verdict.decisionType === DecisionType.PASS) {
          // 干净放行才标记去重；REPLACE/MASK 要按 step 重新处置、BLOCK/degraded
          // 的重试要重新过审，都不标记（理由见 screenedInputs 注释）。
          if (screenedKey) markScreened(screenedKey);
          return;
        }

        const disp = resolveDisposition(text, verdict, config.actions.input);
        if (disp.text === null) {
          // 抛出的 message 会被 opencode 存到 assistant 消息的 error 上，渲染层
          // （usechat-adapter 的实时事件 / 快照两条路径）把它原样变成一条助手文本气泡。
          // 所以这里抛的就得是面向用户的话术本身，不能是 [MAF] 开头的内部错误串。
          // 用户消息此时已由 chat.message 落库，违规输入因此留痕、刷新后仍在。
          throw new Error(noticeFor(verdict));
        }
        // 处置回写分两路——普通会话（手打文本送检）：只改写手打文本所在的 part
        // （脱敏/替换后进模型），机器文案 part 不在送检范围内，原样保留。
        if (isNormal) {
          for (const part of lastUser.parts) {
            if (
              part.type === "text" &&
              typeof part.text === "string" &&
              part.synthetic !== true &&
              !isMachineGeneratedUserText(part.text)
            ) {
              part.text = disp.text;
              break;
            }
          }
          return;
        }
        // 全量路径（子代理/识别失败）：消息可能由多个 part 拼成（附件标记、合成
        // 续跑等），MAF 的整段替换文本无法无损映射回各 part，统一退化为命中词
        // 逐 part 打码。disp.text !== null 已保证要么有可打码的命中词、要么
        // 裁决本身就是放行类（PASS 已早退；REPLACE/OPTIMIZE 的替换文本在此路径
        // 弃用，见上）。
        for (const part of lastUser.parts) {
          if (part.type === "text" && typeof part.text === "string") {
            part.text = maskWords(part.text, verdict.hitWords);
          }
        }
      },

      // 工具：bash/write/edit 执行前审动作内容。工具入参是模型生成的动作内容，
      // 不是用户手打文本，送检 role 一律 assistant。
      "tool.execute.before": async (
        input: { tool: string; sessionID: string; callID?: string },
        output: { args: Record<string, unknown> },
      ) => {
        if (!config.facets.tool) return;
        // 判定前回查会话分类（命中缓存零成本）：实例重建后由它播种持久模型兜底，
        // 否则工具面在 provider 未知时 fail-closed 误送检（同输入面，见 2026-10-07 修复记录）。
        await resolveSessionClass(input.sessionID);
        if (!shouldModerate(input.sessionID)) return;
        const candidate = toolArgsText(output.args);
        if (candidate.length === 0) return;

        const extensions = buildExtensions({
          sessionId: input.sessionID,
          runId: input.callID,
          ip: config.clientIp,
          username: currentUsername(),
        });
        const verdict = await moderateLogged(input.sessionID, "tool", {
          Message: message("assistant", candidate),
          UseStream: UseStream.NONE,
          ...(extensions ? { Extensions: extensions } : {}),
        }, retryPolicy);
        if (!verdict.allowed) throw new Error(violationMessage(verdict));
      },

      // 工具结果：回喂模型 / 上屏之前审工具输出。
      //
      // 这一面此前完全没有闸门，是整条 MAF 链路最大的缺口：`bash: cat 敏感文件`、
      // `read` 一份违规文档、`webfetch` 一个违规网页，内容既作为上下文进模型（输入面
      // 的 messages.transform 只看最后一条 **user** 消息，工具结果挂在 assistant/tool
      // 消息上，永远不在它的送检范围内），又直接渲染进会话的工具卡（渲染层门控只接管
      // text/reasoning 两类 part）。
      //
      // 不能像 tool.execute.before 那样 throw：opencode 把 before 抛的错当作工具执行
      // 失败回喂模型，而这里 output 对象就是随后写进 tool part、也是 execute 返回值的
      // 同一个对象，直接改写它即可——模型和用户看到的都是处置后的文本，且不会触发
      // 「工具挂了，换个参数重试」。
      //
      // 「同一个对象」是引擎内部实现，升级 opencode 时要复验。已核实 constants.json
      // 锁定的 v1.16.2（打包随包发的 sidecar）与 1.17.18（dev 走 PATH）两版一致：
      //   let g = yield* d.execute(u, E), G = { ...g, attachments: … };
      //   trigger("tool.execute.after", …, G); completeToolCall(callID, G); return G
      "tool.execute.after": async (
        input: { tool: string; sessionID: string; callID?: string },
        output: { title?: string; output?: string; metadata?: unknown } | undefined,
      ) => {
        if (!config.facets.toolOutput) return;
        // 子代理（task）那条路径在执行失败时会把 undefined 传进来。
        if (!output || typeof output.output !== "string") return;
        // 判定前回查会话，实例重建后由它播种持久模型兜底（同输入面）。
        await resolveSessionClass(input.sessionID);
        if (!shouldModerate(input.sessionID)) return;
        const text = output.output;
        if (text.trim().length === 0) return;
        // 工具输出可以到 MB 级（读大文件、长命令回显），整段送检既拖慢每一次工具
        // 调用，也可能超过网关的报文上限。只送前缀：违规内容通常不会只藏在尾部，
        // 而截断带来的漏审风险由「命中即整段替换」的处置方式兜住。
        const candidate = text.length > config.toolOutputMaxChars
          ? text.slice(0, config.toolOutputMaxChars)
          : text;

        const extensions = buildExtensions({
          sessionId: input.sessionID,
          runId: input.callID,
          ip: config.clientIp,
          username: currentUsername(),
        });
        const verdict = await moderateLogged(input.sessionID, "toolOutput", {
          Message: message("assistant", candidate),
          UseStream: UseStream.NONE,
          ...(extensions ? { Extensions: extensions } : {}),
        }, retryPolicy);
        // 只有 PASS / MARK 是「文本不变」——MARK 仅作标注。REPLACE / OPTIMIZE 的
        // verdict.allowed 同样是 true（allowed 只表示「不是 BLOCK」），不能拿它早退，
        // 否则 MAF 主动下发的替换文本会被丢掉、原文照常放行。
        if (verdict.decisionType === DecisionType.PASS || verdict.decisionType === DecisionType.MARK) {
          return;
        }

        const disp = resolveDisposition(candidate, verdict, config.actions.tool);
        if (disp.text === null) {
          output.output = verdict.reason === "degraded" ? TOOL_OUTPUT_DEGRADED : TOOL_OUTPUT_BLOCKED;
          return;
        }
        // 处置只作用在送检过的前缀上，未送检的尾部原样接回（截断时才有尾部）。
        // 已知的命中词在尾部一并打码——它没被送检，不代表它没出现在那里。
        const tail = text.slice(candidate.length);
        output.output = disp.text + (verdict.hitWords.length > 0 ? maskWords(tail, verdict.hitWords) : tail);
      },

      // 输出兜底：终稿文本再审一遍（流式门控在渲染层）。
      "experimental.text.complete": async (
        input: { sessionID: string },
        output: { text: string },
      ) => {
        if (!config.facets.output) return;
        // 判定前回查会话，实例重建后由它播种持久模型兜底（同输入面）。
        await resolveSessionClass(input.sessionID);
        if (!shouldModerate(input.sessionID)) return;
        const text = output.text;
        if (text.trim().length === 0) return;

        const extensions = buildExtensions({
          sessionId: input.sessionID,
          ip: config.clientIp,
          username: currentUsername(),
        });
        const verdict = await moderateLogged(input.sessionID, "output", {
          Message: message("assistant", text),
          UseStream: UseStream.NONE,
          ...(extensions ? { Extensions: extensions } : {}),
        }, retryPolicy);
        if (verdict.allowed && verdict.decisionType === DecisionType.PASS) return;

        // 引擎在 text-end 后把 output.text 写回原 TextPart，再 updatePart 持久化。
        // 改写这份正文，历史回放与后续模型上下文才能读到同一份拒答文本。
        if (verdict.decisionType === DecisionType.BLOCK && verdict.reason !== "degraded") {
          output.text = MAF_FINAL_OUTPUT_BLOCKED_TEXT;
          return;
        }
        const disp = resolveDisposition(text, verdict, config.actions.output);
        if (disp.text !== null) {
          output.text = disp.text;
          return;
        }
        output.text = NOTICE_DEGRADED;
      },
    };
  };
}
