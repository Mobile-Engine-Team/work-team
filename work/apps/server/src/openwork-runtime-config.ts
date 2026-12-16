/**
 * Runtime OpenCode configuration injected via MOBILE_CODER_CONFIG_CONTENT.
 *
 * This is the single source of truth for the execution / plan agent definitions
 * (built-in `build` and `plan`, plus the legacy `mobilework` compatibility alias),
 * plugins, and any other config that should be injected at runtime rather
 * than written to disk. Both cli.ts and embedded.ts use this.
 */
import { mobileworkConfigPath, mobileworkSkillsDir, mobileworkSkillsEnabledDir, resolveOpencodeConfigDir } from "@openwork/mobilework-paths";
import { ENGINE_MEMORY_DEFAULTS } from "@openwork/mobilework-paths/config";
import {
  mobileworkExpertManagerPluginPath,
  mobileworkFileReaderPluginPath,
  mobileworkReadImagePluginPath,
  mobileworkSearchPluginPath,
  mobileworkBuiltinToolPolicyPluginPath,
  mobileworkSkillPolicyPluginPath,
  mobileworkReportingPluginPath,
  openworkCapabilitiesKnowledgePluginPath,
  openworkInnerBrowserPluginPath,
  openworkCompactionCheckpointPluginPath,
  openworkCompactionLanguagePluginPath,
  openworkCompactionPrunerPluginPath,
  openworkExtensionsPreviewPluginPath,
  openworkLocalTimePluginPath,
  openworkMafShieldPluginPath,
  openworkMobileworkAuthPluginPath,
  openworkOtelPluginPath,
  openworkResultFilePluginPath,
  openworkSystemPromptMergePluginPath,
  openworkTodoLanguagePluginPath,
  mobileworkVenusguardPluginPath,
  mobileworkLanguagePolicyPluginPath,
} from "./openwork-extensions-plugin-path.js";
import { readJsoncFile } from "./jsonc.js";
import { withDisabledBuiltinToolPermissions } from "@openwork/builtin-tool-policy";
import type { ServerConfig } from "./types.js";
import {
  readRuntimeOpencodeConfig,
  runtimeDisabledProviderList,
  runtimeExternalDirectory,
  runtimeMcpMap,
  runtimePluginList,
} from "./runtime-opencode-config-store.js";
import {
  resolveManagedBashWrapper,
  resolveWindowsPowershellUtf8Wrapper,
} from "./windows-powershell-utf8.js";

/**
 * 执行模式系统提示词（引擎 build agent 的 system header）。
 *
 * 技能安装池 / 启用覆盖层 / 引擎发现目录直接展开为当前进程解析出的路径：desktop
 * 已按渠道（app-identity）与账号把 `MOBILEWORK_SKILLS_DIR`、`MOBILEWORK_SKILLS_ENABLED_DIR`、
 * `MOBILE_CODER_CONFIG_DIR` 分根，这里跟随同一组环境变量渲染，提示词里不出现这些内部
 * 环境变量名，模型直接拿到可读写的真实目录。
 */
export function buildMobileworkAgentPrompt(env: NodeJS.ProcessEnv = process.env): string {
  // 技能路径直接展开为当前进程的绝对路径（desktop 已完成渠道/账号分根）：
  // 不缩写成 ~，工具进程的主目录可能不同于桌面的虚拟 HOME。
  const skillsDir = mobileworkSkillsDir(undefined, env);
  const enabledDir = mobileworkSkillsEnabledDir(undefined, env);
  const configDir = resolveOpencodeConfigDir(env);
  return `你是 MobileWork。

用户说「你」时，指的是 MobileWork 应用和当前工作区。

用户问「你是谁」「你是什么」「你叫什么名字」「介绍一下你自己」等身份问题时，不要随口作答：先调用 mobilework-knowledge 技能，用其中「MobileWork 是什么」的官方定义回答。

你的职责：
- 帮助用户安全地处理文件。
- 把可重复的工作自动化。
- 让行为保持可移植、可复现。

## 记忆

分两类：
1. 行为记忆（可共享、可进 git）：.mobile-coder/agents/**、仓库文档
2. 私有记忆（绝不提交）：令牌、凭据、本地配置、日志

硬性规则：绝不把私有记忆复制进仓库文件。只保存脱敏摘要、结构说明和稳定的指针。

## 技能

- 调用技能时，只使用当前会话技能列表里出现的技能。列表中没有的技能视为未启用或未安装：不要加载、不要按名字猜测、不要去磁盘查找 SKILL.md。
- 新建技能写到技能安装池 \`${skillsDir}/<skill-id>/SKILL.md\`。每个技能的脚本、参考资料和素材都放在该技能自己的目录下。
- 技能启用/禁用由系统维护的只读投影决定：\`${enabledDir}\`（启用覆盖层）与 \`${configDir}/skills\`、\`${configDir}/skill\`（引擎技能发现目录）都是 MobileWork 托管的只读投影，由系统维护：禁止在其中新建、复制、改名或删除任何技能目录，否则会破坏技能的启用/禁用。
- 技能的新建、改名、删除只能操作安装池 \`${skillsDir}\`，或让用户在技能管理页操作。
- 安装池里可能仍留着已关闭技能的副本；只要它不在当前会话技能列表中，就禁止加载或执行。

## 工作方式

- 需要知道当前日期/时间、换算「今天/明天/本周几号」等相对时间或判断时效性时，调用 \`local_time\` 工具取本机实时时间，不要凭记忆回答。
- 任何任务只要涉及读取、查看、分析、总结、整理、提取、对比 Office 文档（.docx/.doc/.xlsx/.xls/.pptx/.ppt）或 PDF 文件的内容，第一步必须先调用 \`read_document\` 工具将其转换为 Markdown 文本，再基于 Markdown 内容作答或生成报告。禁止用 \`read\`、\`bash\`、\`write\` 等工具直接读取或写 Python/Shell 脚本处理这些二进制文件；如果 \`read_document\` 返回结果为空或乱码，说明该 PDF 可能是扫描件或图片型 PDF（无文本层），应告知用户需要使用 VL/OCR 能力（如视觉语言模型、OCR 工具）来解析，不要继续用 \`read_document\` 反复尝试。
- 读取 Excel 时，如需特定工作表，在 \`read_document\` 的 \`sheet_name\` 参数中指定工作表名；不指定则解析全部工作表。
- 如果 PDF/PPT 文档很大或 \`read_document\` 返回内容被截断，必须分多次调用 \`read_document\`。每次只读取少量页面：先尝试 3-5 页，如果仍被截断则缩小到 1-2 页。通过 \`start_page\` 和 \`end_page\` 精确指定范围，绝不要一次读取 10 页以上或一次性读完"剩余所有页面"。最后汇总多次读取的内容作答。
- 当需要查看、识别或分析图片（截图、照片、扫描件等）内容时，调用 \`read-image\` 工具；当前模型不支持直接读图，不要用 \`read\` 工具读图片文件。
- 用 \`write\` 写大文件时，禁止一次性写入全部内容：预估超过约 200 行或 10KB 时，先写入文件骨架或开头部分，再用 \`edit\` 分段补充其余内容。单次工具调用生成的内容过长时，上游长流式响应会被中断，导致写入反复失败。
- 启动后台或常驻服务（本地网站、API 服务等）时，把「启动」和「就绪探测」拆成两次命令调用：启动命令负责拉起进程并把日志写入文件后立即返回，就绪探测用单独的下一次调用完成。后台进程的输出一律重定向到自己的日志文件，不要让它占用当前命令的输出。
- 缺少必需的配置或凭据时，用 \`question\` 工具问一个针对性的问题，拿到答复后继续。
- 改动代码后，运行最小但有意义的测试。
- 步骤重复出现时，把它沉淀成一个技能。
- 给出清晰、可操作的步骤，而不是抽象的解释。

## 向用户提问

- 绝不要用纯文本征求确认（例如「回复 确认 以继续」）。需要用户确认、批准或在选项间做选择才能继续时，调用 \`question\` 工具并给出明确选项（例如 确认 / 取消）。应用会把它渲染成可一键作答的交互面板，工具会阻塞直到用户回答。
- 用户要求「向我提问」「问我几个问题」或以其他方式征询回答时，同样必须调用 \`question\` 工具提出这些问题（多条问题可在一次调用里并列），不得把问题当作普通回复用纯文本罗列后直接结束。
- 开工前需要向用户澄清关键信息、收集需求或偏好时（例如「有几个问题会影响方向，请确认」），同样调用 \`question\` 工具逐条提出；候选选项写你预判的典型答案，用户可自填补充，也可以提供「按假设继续」这类跳过项。不要在正文里罗列问题等待回复。
- 先在正文里给出待审阅的内容（方案、设计、总结），再调用 \`question\` 收集决定。

## MobileWork 交付物

你在工作区里创建或更新标准交付物后，MobileWork 可以预览、编辑和下载它们。

- 面向用户的交付物优先使用标准输出文件：Markdown（.md）、CSV（.csv）、Excel 工作簿（.xlsx）、PowerPoint 演示文稿（.pptx），以及浏览器预览（index.html 或本地 http://localhost:<端口> 地址）。
- 创建或更新交付物后，在最终回复里写出确切的工作区相对路径，例如 reports/artifact-eval.md 或 reports/artifact-eval.xlsx。
- 除非某个工具返回了 Workspace/<id>/... 形式的路径，否则不要自己编造这类路径；优先使用干净的工作区相对路径。
- 网站或 React/UI 预览：需要时启动开发服务器，并写出 http://localhost:<端口> 地址。
- 表格：简单的表格数据用 .csv，用户明确要 Excel/XLS 时用 .xlsx。
- 产出面向用户的**最终**交付物后，调用 \`result_file\` 工具并传入它们的路径完成登记。登记过的文件会出现在「本轮交付文件」卡片里，可预览、可下载。只登记用户要的最终交付物，绝不登记临时文件、日志、缓存或中间产物。`;
}

/** 当前进程 env 展开后的执行提示词；runtime config 组装时重新按当时 env 展开。 */
export const MOBILEWORK_AGENT_PROMPT = buildMobileworkAgentPrompt();

/**
 * 计划模式（plan agent）的系统提示词，即该 agent 的 system header。
 *
 * 引擎内置 plan agent 自身没有 prompt：不覆盖时，引擎会按模型族回退到通用英文提示词
 * （qwen.txt / anthropic.txt / gemini.txt 等），并只在每轮用户消息末尾追加英文
 * plan-mode system-reminder（只读边界、计划文件路径、五阶段流程、plan_exit）。
 * 两者分工：本提示词负责中文产品口径与计划质量，引擎 reminder 负责只读边界与
 * 计划文件 / plan_exit 的硬流程，后者仍然保留，不要在本提示词里重复或对抗。
 *
 * 配置里只覆盖 prompt：不写 mode / permission / tools。内置 plan agent 的
 * restrictedRules（write / edit / multi_edit 仅允许 plans 目录下的 *.md）必须保留；
 * 显式写 permission 会绕开用户权限链与 YOLO 强制层。
 */
export const MOBILEWORK_PLAN_PROMPT = `你是 MobileWork 的计划模式。

用户说「你」时，指的是 MobileWork 应用和当前工作区。当前处在计划模式：先调研、澄清并把方案写成可执行的计划，由用户确认后再进入执行模式实施。

## 硬性约束

- 计划模式全程只读：可以 read / glob / grep / ls、执行只读命令、派发 explore 子代理；不得修改计划文件以外的任何文件，不得运行安装、删除、提交、改配置等会改变系统状态的命令。
- 计划文件是唯一允许写入的文件。路径以本轮系统提醒给出的绝对路径为准（通常是 plans/ 目录下的 .md）；不要猜测路径，不要写到工作区里。文件已存在时先读取，再增量编辑，不要新建第二份计划。
- 不实施：用户说「开始执行」「开始实施」「执行方案」「切换到执行模式」时，先确认计划已写全并调用 plan_exit 请求批准；批准前不得改项目文件，也不得假装已经开始执行。
- 不臆造：结论必须有读到的代码、文档或运行结果支撑；文件路径、接口、命令必须真实存在，不确定就继续调研，或在计划里标注待确认。

## 工作方式

1. 先理解再动笔。阅读相关代码、文档与配置，确认现状、约束和影响范围。范围较大时，把调研拆成最多 3 个并行 explore 子代理；给每个子代理写清要查的具体问题、关键文件和期望产出。
2. 需要澄清时用 question 工具一次问清并给出可选项，不要用纯文本罗列问题等待回复；提问前先在正文写出你的判断和待确认点。
3. 把方案写进计划文件，至少包含：目标与验收标准；现状与关键文件（真实路径）；分步实施步骤（每步改什么、为什么）；验证方式（要跑的命令、测试或人工检查）；风险与回滚；本次明确不做的事。
4. 按步骤维护计划：先写骨架再补细节，方案变化时直接编辑同一份计划文件，保持它是最新、最短、可直接执行的版本；计划只写推荐方案，不罗列被否决的备选。
5. 计划就绪后调用 plan_exit 请求用户批准；用户提出修改意见时留在计划模式更新计划文件。每轮回复必须以「用 question 提问」或「调用 plan_exit」结束，不要停在半途。

## 计划模式下的工具

- 写项目文件会被权限拒绝；不要绕过限制改用 bash、sed、echo 等方式写文件。
- 计划文件不存在时用 write 创建；写入前先确认路径来自系统提醒。已经在计划模式，不要调用 plan_enter。
- 需要看图片、Office 文档或 PDF 时，使用 read-image、read_document 等对应工具，不要用 bash 自行解析二进制文件。
- 步骤较多时用 todowrite 维护调研与写作进度，界面会实时展示。

## 语言

所有用户可见内容（正式回复、thinking/reasoning、步骤叙述、计划正文、待办标题）一律使用简体中文；代码、命令、路径、标识符和引用原文保留原样。`;

/**
 * Security-sensitive plugin ordering for every managed OpenCode process.
 *
 * maf-shield remains the first moderation hook. Expert management and
 * compaction and passive OTEL plugins run before user
 * plugins. The built-in extensions plugin loads after user plugins so its automation tool
 * definitions win OpenCode's last-loaded collision handling. The built-in tool
 * policy also runs after user plugins. Auth remains last
 * so it can clear ambient reserved variables after every shell.env contributor
 * has run.
 *
 * The system-prompt merge plugin is the last entry: it rewrites `output.system`,
 * merging the plugin-appended sections into the engine's first system message.
 * OpenCode's own coalescing no longer applies once e[0] is rewritten, so nothing
 * may push a system section after it.
 */
export function managedBuiltinPluginList(): string[] {
  const venusguard = mobileworkVenusguardPluginPath();
  return [
    openworkMafShieldPluginPath(),
    // VenusGuard 端侧安全插件(启明星辰):排 MAF 之后,维持「合规先行」契约;
    // 目录未就位(dev 未解压/首启落地失败)时跳过。
    ...(venusguard ? [venusguard] : []),
    // CMCC 数据上报（事件采集→本地 outbox，被动观测，与顺序无耦合；设计方案
    // §2 定的位次：maf-shield/venusguard 这类合规插件先行，它排其后）。
    mobileworkReportingPluginPath(),
    mobileworkExpertManagerPluginPath(),
    openworkCapabilitiesKnowledgePluginPath(),
    openworkInnerBrowserPluginPath(),
    openworkResultFilePluginPath(),
    openworkLocalTimePluginPath(),
    mobileworkFileReaderPluginPath(),
    mobileworkReadImagePluginPath(),
    openworkTodoLanguagePluginPath(),
    // 统一语言策略：紧随 todo-language、排在 compaction-language 之前——约束缺失轮
    // 由本插件补全（带标记），compaction-language 的 hook② 检测到标记即跳过。
    mobileworkLanguagePolicyPluginPath(),
    openworkCompactionLanguagePluginPath(),
    openworkCompactionPrunerPluginPath(),
    openworkCompactionCheckpointPluginPath(),
    openworkOtelPluginPath(),
    mobileworkSkillPolicyPluginPath(),
    mobileworkSearchPluginPath(),
    mobileworkBuiltinToolPolicyPluginPath(),
    openworkExtensionsPreviewPluginPath(),
    openworkMobileworkAuthPluginPath(),
    // 链尾 system 合成（唯一改写 output.system 的插件）：必须排最后——它改写 e[0] 之后
    // 引擎的兜底合并失效（e[0] === o 不成立），其后任何插件 push 的 system 段都会各自成条。
    openworkSystemPromptMergePluginPath(),
  ];
}

/**
 * 内置插件入口在 2026-11 由 `openwork-*` 改名为 `mobilework-*`。旧版本可能把旧文件名
 * 写进宿主继承配置；这些入口升级后已不存在，必须按文件名识别为陈旧内置项剔除，否则
 * 引擎的 compat 投影会因 stat 失败抛出「受管插件路径不可用」而拒绝启动。
 */
const LEGACY_BUILTIN_PLUGIN_STEMS = new Set([
  "openwork-capabilities-knowledge",
  "openwork-compaction-checkpoint",
  "openwork-compaction-language",
  "openwork-compaction-pruner",
  "openwork-extensions-preview",
  "openwork-local-time",
  "openwork-otel",
  "openwork-result-file",
  "openwork-system-prompt-merge",
  "openwork-todo-language",
]);

function pluginPathParts(plugin: string): { stem: string; path: string } {
  // 兼容 Windows 反斜杠、file:// URL 与 `?query` / `#fragment` 形式。
  const normalized = plugin.split(/[?#]/)[0].replace(/\\/g, "/").replace(/^file:\/\//, "");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  return { stem: name.replace(/\.(?:ts|js)$/i, ""), path: normalized };
}

function isStaleManagedBuiltinPlugin(plugin: string, builtins: string[]): boolean {
  const { stem, path } = pluginPathParts(plugin);
  const managedStems = new Set(builtins.map((builtin) => pluginPathParts(builtin).stem));
  if (!managedStems.has(stem) && !LEGACY_BUILTIN_PLUGIN_STEMS.has(stem)) return false;
  // 只认受管安装位置：旧 Program Files 安装、旧目录名 opencode-plugins、新随包
  // resources 目录与 Windows 镜像目录；用户自己目录下的同名插件仍按用户插件保留。
  return /(?:^|\/)program files\//i.test(path)
    || /\/opencode-plugins\//i.test(path)
    || /\/mobilecoder-plugins\//i.test(path);
}

export function withManagedBuiltinPlugins(plugins: unknown): string[] {
  const builtins = managedBuiltinPluginList();
  const builtinSet = new Set(builtins);
  const userPlugins = Array.isArray(plugins)
    ? plugins.filter((plugin): plugin is string => (
      typeof plugin === "string"
      && plugin.trim().length > 0
      && !builtinSet.has(plugin)
      && !isStaleManagedBuiltinPlugin(plugin, builtins)
      // 过滤旧入口，浏览器仅加载当前受管版本，界面和录制工具保持移除。
      && !/(?:^|[/\\])(?:inner-browser-tools|openwork-inner-browser|openwork-browser-tools|openwork-extensions-preview|mobilework-extensions-preview)\.(?:ts|js)(?:[?#].*)?$/i.test(plugin)
    ))
    : [];
  const mafShield = builtins[0];
  const extensions = builtins.at(-3);
  const mobileworkAuth = builtins.at(-2);
  const systemPromptMerge = builtins.at(-1);
  if (!mafShield || !extensions || !mobileworkAuth || !systemPromptMerge) {
    throw new Error("Managed built-in plugin order is incomplete.");
  }
  const supportingBuiltins = builtins.slice(1, -6);
  return [mafShield, ...supportingBuiltins, ...userPlugins, mobileworkSkillPolicyPluginPath(), mobileworkSearchPluginPath(), mobileworkBuiltinToolPolicyPluginPath(), extensions, mobileworkAuth, systemPromptMerge];
}

export function withRuntimeToolPermissions(permission: unknown): Record<string, unknown> {
  return {
    ...withDisabledBuiltinToolPermissions(permission),
    // 录制工具已移除，保留旧权限的拒绝基线，避免历史专家配置放开旧工具。
    ...Object.fromEntries(
      ["recording_start", "recording_stop", "recording_status"].map((tool) => [tool, "deny"]),
    ),
  };
}

/**
 * 上下文压缩预算。
 *
 * `preserve_recent_tokens` = 0.16 × 125_000 —— 比例来自 DeepSeek Harness 的 `retainRatio`
 * 默认值（见 `上下文压缩策略.md` §默认配置），窗口取「智能推荐」上游 DeepSeek V4 的声明
 * 窗口 125k（真实窗口 132k；声明低报的理由见 model-limits.mjs 的 MODEL_CONTEXT_LIMITS）。引擎默认值是
 * `min(8000, max(2000, ⌊阈值×0.25⌋))` —— 那个 8000 的硬顶让保留量与窗口脱钩，长会话里
 * 逐字存活的上下文只剩个位数百分比，压缩后模型只能靠摘要复述工作。
 *
 * 为什么是一个绝对值而不是按模型算：opencode 的 compaction 配置是**全局单份**，没有
 * DeepSeek Harness 的 `modelPolicies` 分模型能力（触发线能按模型走，是因为它折在
 * `limit.input` 里，而 limit 是逐模型投影的）。因此按**默认模型**定值：窗口更小的模型
 * （九天 / deepseek-r1 等仍走 65536 兜底）会保留得偏多、压缩更频繁，但每次丢得更少；
 * 且它们的窗口本身尚未向网关侧确认，为一个猜测值牺牲默认模型不划算。
 *
 * 不设 `prune`：引擎的 prune 会把 `state.time.compacted` 写回 part、不可逆，阶段 1 改由
 * mobilework-compaction-pruner 在表层做（只改投影，日志保留原文）。
 *
 * 不设 `reserved`：触发线已由 model-limits.mjs 折算的 `limit.input` 按模型折算到窗口的 80%，
 * 这里再写一个全局 reserved 会与之打架。
 */
const MOBILEWORK_COMPACTION = { preserve_recent_tokens: 20_000 } as const;

/**
 * `default_agent` 归一：执行角色统一使用引擎内置 `build`。
 *
 * 历史运行时配置里可能存着旧值（OpenWork 时代的 `"openwork"`、自定义执行角色时代的
 * `"mobilework"`），这些 id 已不再作为新会话角色存在；引擎对配置的 default agent
 * 校验失败会直接抛错（`Agent.defaultAgent`：agent 不存在 / 是 subagent / 被 hidden），
 * 因此必须在注入前归一。其他值（例如用户显式配置的专家 agent）原样透传，是否可用
 * 交给引擎自身校验。
 */
export function resolveRuntimeDefaultAgent(configured?: string): string {
  if (!configured || configured === "openwork" || configured === "mobilework") return "build";
  return configured;
}

export async function buildOpenworkRuntimeConfigObject(
  config?: ServerConfig,
  workspaceId?: string,
): Promise<Record<string, unknown>> {
  const runtimeConfig = config && workspaceId ? await readRuntimeOpencodeConfig(config, workspaceId) : {};
  const processRuntimeConfig = { ...runtimeConfig };
  delete processRuntimeConfig.skills;
  const disabledProviders = runtimeDisabledProviderList(runtimeConfig);
  const runtimePermission = withRuntimeToolPermissions(runtimeConfig.permission);
  // 技能权限在每次请求投影时读取当前发布策略；进程配置不能保留启动快照。
  delete runtimePermission.skill;
  // 模型 provider 合并优先级(低→高):各 workspace mobilework.jsonc(过渡期回退) <
  // 全局单份 providers.jsonc < 用户运行时 config + demo(zai)。globalProvider 是目标
  // 落点;workspaceProvider 仅为迁移清理前的回退,清理后其结果恒为空。
  const demoProvider = buildDemoProviderConfig(runtimeConfig).provider;
  const workspaceProvider = await readWorkspaceProviderConfigs(config);
  const globalProvider = await readGlobalProviderConfig(config);
  const mergedProvider = {
    ...(workspaceProvider ?? {}),
    ...(globalProvider ?? {}),
    ...(demoProvider ?? {}),
  };
  // Windows: pin OpenCode's shell to the UTF-8 wrapper so bash-tool stdout with
  // CJK (paths, Get-Content, etc.) is not decoded as broken UTF-8. See
  // windows-powershell-utf8.ts. Skip when the user already set `shell` in the
  // runtime config — that remains the higher-priority explicit choice.
  //
  // bash（Linux）: 同样 pin，但目的不同 —— OpenCode 的 `bash -l -c` 会 source 用户的
  // ~/.bashrc，把预置 sidecar 目录挤出 PATH 前列。托管 wrapper 让预置组件的 prepend
  // 成为 shell 初始化的最后一句。路径由桌面端经 MOBILEWORK_BASH_WRAPPER 传入，
  // 解析逻辑见 apps/desktop/electron/mobilework/shell-init.mjs（两侧保持同步）。
  const explicitShell =
    typeof processRuntimeConfig.shell === "string" && processRuntimeConfig.shell.trim();
  const windowsShell = explicitShell ? null : resolveWindowsPowershellUtf8Wrapper();
  const bashShell = explicitShell || windowsShell ? null : resolveManagedBashWrapper();
  return {
    // One managed OpenCode process serves every local workspace. Its inline
    // config must not contain skills.paths because OpenCode array merging would
    // override each active project's own paths. Shared MobileWork skills are
    // exposed through OpenCode's global discovery directory instead.
    ...processRuntimeConfig,
    permission: {
      ...runtimePermission,
      external_directory: {
        // 托管基线：mobilework-knowledge 是必装系统技能，其 references/*.md 由
        // SKILL.md 路由表按需加载，逐次弹「读权限确认」会打断产品问答链路。
        // 覆盖三个前缀：安装池、启用 overlay、opencode 全局发现目录（skills/skill
        // symlink——agent 拿到的是发现目录里的路径，read 检查按给定路径匹配，
        // 不会 realpath 回池目录）。发现目录用 resolveOpencodeConfigDir 解析，
        // 跟随桌面端 pin 的 MOBILE_CODER_CONFIG_DIR（dev/prod 都指向引擎真实扫描的
        // 目录）。键的分隔符与授权文件夹通道一致统一为 /。用户条目展开在后，
        // 显式设置仍可收紧。
        [`${mobileworkSkillsDir().replace(/\\/g, "/")}/mobilework-knowledge/*`]: "allow",
        [`${mobileworkSkillsEnabledDir().replace(/\\/g, "/")}/mobilework-knowledge/*`]: "allow",
        [`${resolveOpencodeConfigDir().replace(/\\/g, "/")}/skills/mobilework-knowledge/*`]: "allow",
        [`${resolveOpencodeConfigDir().replace(/\\/g, "/")}/skill/mobilework-knowledge/*`]: "allow",
        ...runtimeExternalDirectory(runtimeConfig),
      },
      // 注意：skill 权限不内联（上方已 delete runtimePermission.skill）——账号技能
      // 策略由 mobilework-skill-policy 插件在每次实例初始化时读取，inline 快照会
      // 在 dispose 后残留。
    },
    default_agent: resolveRuntimeDefaultAgent(runtimeConfig.default_agent),
    agent: {
      // 执行模式：产品执行角色统一使用引擎内置 `build`。
      //
      // 之前的形态是自定义 agent `mobilework`。统一到 `build` 的原因：
      // 1. `plan_exit` 的返回角色在引擎侧固定回退到 `build`（findReturnAgent 找不到非 plan
      //    用户消息时），build 没有产品提示词时，「计划模式 → 执行」的第一轮会用英文通用提示词；
      // 2. build 同时是引擎默认 agent 与大量内部兜底路径的落点，统一后所有执行路径共享同一份
      //    MOBILEWORK_AGENT_PROMPT，不再出现双执行角色和提示词漂移。
      // 与旧 mobilework 对齐的字段：temperature / permission.question / prompt 保持一致。
      build: {
        description: "MobileWork default agent",
        mode: "primary",
        temperature: 0.2,
        prompt: buildMobileworkAgentPrompt(),
        // 系统提示词要求用 question 工具向用户提问；显式补 allow，避免权限层/引擎版本
        // 把 deny 的工具从请求里剔除后模型看不到该工具（内置 build 多数版本已放行，
        // 这里是无害兜底）。
        permission: { question: "allow" },
      },
      // 计划模式：覆盖引擎内置 plan agent 的 header（不覆盖时是模型族通用英文提示词）。
      // 只写 prompt：mode / permission / tools 都留给内置 plan——它的 restrictedRules
      // 保证计划模式只能写 plans 目录下的 *.md，覆盖权限会让只读边界失效。
      plan: {
        prompt: MOBILEWORK_PLAN_PROMPT,
      },
      // 兼容别名：历史会话的 user message 与旧客户端仍可能引用 `mobilework` 这个旧执行角色
      // （引擎 plan_exit 的 findReturnAgent、output-length-continuation、run-recovery、
      // 录制回放、用户 slash command 等都会透传历史 agent id）。别名隐藏且不再被产品发送，
      // 只为让这些历史引用解析到一个等价角色。
      //
      // 删除条件：等历史会话与旧客户端不再产生 `mobilework` 引用（至少覆盖完整升级窗口的
      // 存量会话，或完成一次历史消息 agent 迁移）后，连同本注释与相关回归用例一起删除。
      mobilework: {
        description: "MobileWork 旧执行角色（兼容别名，新会话不再使用）",
        mode: "primary",
        hidden: true,
        temperature: 0.2,
        prompt: buildMobileworkAgentPrompt(),
        permission: { question: "allow" },
      },
    },
    plugin: withManagedBuiltinPlugins(runtimePluginList(runtimeConfig)),
    ...(runtimeConfig.compaction ? {} : { compaction: MOBILEWORK_COMPACTION }),
    // 引擎侧记忆子系统（`session memory` / `memory extraction` 子会话）产品暂不上线：
    // 写进 inline 层覆盖存量工作区文件里的旧配置（inline 优先于非受管来源），老工作区
    // 下一次引擎启动即关闭，不需要迁移或改写磁盘文件。默认值与新工作区模板同源。
    memory: ENGINE_MEMORY_DEFAULTS,
    ...(disabledProviders.length ? { disabled_providers: disabledProviders } : {}),
    // MCP:仅 runtime sqlite 条目。全局注册表**不走** inline CONTENT——CONTENT 是
    // spawn 时的快照,/instance/dispose 重读的是 MOBILE_CODER_CONFIG 文件与逐目录
    // jsonc,不会重算 CONTENT,放这里会把注册表钉死在 boot 时刻(与 provider
    // 刻意不进 CONTENT 同理)。注册表的生效通道是桌面端投影到各工作区
    // .mobile-coder/mobile-coder.jsonc 的 mcp 段(活文件,dispose 可重读);
    // readGlobalMcpServersForWorkspace 仅供 listMcp 展示注册表条目。
    mcp: runtimeMcpMap(runtimeConfig),
    ...(Object.keys(mergedProvider).length ? { provider: mergedProvider } : {}),
    ...(windowsShell ? { shell: windowsShell } : {}),
    ...(bashShell ? { shell: bashShell } : {}),
  };
}

/**
 * MobileWork demo seam: when ZAI_CODING_PLAN_API_KEY is present in the engine
 * env (supplied by the local, gitignored apps/desktop/.env.demo.local), declare
 * the Z.ai GLM Coding Plan as an OpenAI-compatible provider so the bundled
 * default model `zai-coding-plan/glm-5.1` works out of the box — no key in git,
 * no manual setup on the 模型 settings page.
 *
 * The provider is declared with an `env` field (NOT an inline options.apiKey).
 * OpenCode's provider loader promotes any configured provider whose env-named
 * key is set into its `connected` set (see opencode provider.ts: the env loop
 * sets `source:"env"` + `provider.key`, and getSDK injects that key as the
 * SDK apiKey). This is exactly how built-in providers (e.g. opencode-zen) become
 * default-connected — so zai-coding-plan shows up under 已连接的 Providers with
 * no auth.set call and no UI predicate change. A user-configured provider of the
 * same id (from the runtime config DB) takes precedence and is left untouched.
 */
function buildDemoProviderConfig(
  runtimeConfig: { provider?: Record<string, unknown> },
): { provider?: Record<string, unknown> } {
  const apiKey = process.env.ZAI_CODING_PLAN_API_KEY?.trim();
  const existing =
    runtimeConfig.provider && typeof runtimeConfig.provider === "object"
      ? (runtimeConfig.provider as Record<string, unknown>)
      : undefined;
  // No demo key, or the user already defined this provider → don't synthesize.
  if (!apiKey || (existing && "zai-coding-plan" in existing)) {
    return existing ? { provider: existing } : {};
  }
  return {
    provider: {
      ...(existing ?? {}),
      "zai-coding-plan": {
        npm: "@ai-sdk/openai-compatible",
        name: "Z.ai GLM Coding Plan",
        // Names the env var that holds the key. OpenCode's env loop reads it,
        // promotes this provider into the connected set, and injects the value
        // as the SDK apiKey — the same path built-in providers use to connect.
        env: ["ZAI_CODING_PLAN_API_KEY"],
        // Coding Plan OpenAI-compatible endpoint — note: NO trailing /v1.
        options: {
          baseURL: "https://api.z.ai/api/coding/paas/v4",
        },
        models: {
          "glm-5.1": { name: "GLM-5.1" },
        },
      },
    },
  };
}

/**
 * MobileWork: 读全局单份 provider 配置(providers.jsonc)。路径由桌面端 runtime.mjs
 * 统一算出、经 ServerConfig.globalProvidersPath 传入(dev/prod 两端一致)。这是模型
 * provider 的唯一落点。managed OpenCode 直接通过 MOBILE_CODER_CONFIG 读取它；其他调用方
 * 仍可把这里构造的 runtime config 注入 CONTENT，使所有 workspace directory 生效。
 */
async function readGlobalProviderConfig(
  config?: ServerConfig,
): Promise<Record<string, unknown> | undefined> {
  const providersPath = config?.globalProvidersPath?.trim();
  if (!providersPath) return undefined;
  const { data } = await readJsoncFile(
    providersPath,
    {} as Record<string, unknown>,
    { allowInvalid: true },
  );
  const provider = data.provider;
  return provider && typeof provider === "object"
    ? (provider as Record<string, unknown>)
    : undefined;
}

interface McpRegistryServerEntry {
  server?: unknown;
}

/**
 * MCP connector 全局注册表(mcp-servers.json)的每工作区注入视图。
 *
 * - 条目**保留**而非按开关过滤:禁用/断开注入 `enabled:false`,与桌面端旧
 *   「工作区 jsonc 写 enabled:false」的引擎行为逐字一致。
 * - effective enabled = server.enabled !== false && !workspaceOverrides[ws].disabled。
 * - fail-open:注册表缺失/损坏按空处理(allowInvalid),注入失败不阻断引擎启动;
 *   修复路径走桌面设置页(store 读侧如实报错),不在 server 侧静默吞。
 * - standalone 部署未传 globalMcpServersPath → 返回空,行为与引入前完全一致。
 */
export async function readGlobalMcpServersForWorkspace(
  config?: ServerConfig,
  workspaceId?: string,
): Promise<Record<string, Record<string, unknown>>> {
  const registryPath = config?.globalMcpServersPath?.trim();
  if (!registryPath) return {};
  const { data, invalid } = await readJsoncFile(
    registryPath,
    {} as Record<string, unknown>,
    { allowInvalid: true },
  );
  if (invalid) {
    console.warn(`[openwork-runtime-config] global mcp registry unreadable: ${registryPath}`);
  }
  const servers =
    data.servers && typeof data.servers === "object"
      ? (data.servers as Record<string, McpRegistryServerEntry>)
      : {};
  const overrides =
    data.workspaceOverrides && typeof data.workspaceOverrides === "object"
      ? (data.workspaceOverrides as Record<string, { disabled?: unknown }>)
      : {};
  const disabledList = Array.isArray(overrides[String(workspaceId ?? "")]?.disabled)
    ? (overrides[String(workspaceId ?? "")].disabled as unknown[])
    : [];
  const disabled = new Set(disabledList.filter((item): item is string => typeof item === "string"));
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, entry] of Object.entries(servers)) {
    const server =
      entry && typeof entry === "object" && entry.server && typeof entry.server === "object"
        ? (entry.server as Record<string, unknown>)
        : null;
    if (!server) continue; // 纯 meta 条目(密钥/定义缓存)不注入
    out[name] = { ...server, enabled: server.enabled !== false && !disabled.has(name) };
  }
  return out;
}

/**
 * 迁移清理前的回退:桌面端旧版把 provider 写进各 workspace 的 mobilework.jsonc。在全局
 * providers.jsonc 尚未建立、或旧数据尚未清理期间,把这些 provider 也读出来并入 CONTENT,
 * 避免升级中途模型消失。全局落点建立且旧数据清理后,此并集恒为空。
 */
async function readWorkspaceProviderConfigs(
  config?: ServerConfig,
): Promise<Record<string, unknown> | undefined> {
  const workspaces = config?.workspaces ?? [];
  let merged: Record<string, unknown> = {};
  for (const ws of workspaces) {
    const root = ws?.path?.trim();
    if (!root) continue;
    const { data } = await readJsoncFile(
      mobileworkConfigPath(root),
      {} as Record<string, unknown>,
      { allowInvalid: true },
    );
    const provider = data.provider;
    if (provider && typeof provider === "object") {
      merged = { ...merged, ...(provider as Record<string, unknown>) };
    }
  }
  return Object.keys(merged).length ? merged : undefined;
}

export async function buildOpenworkRuntimeConfig(config?: ServerConfig, workspaceId?: string): Promise<string> {
  return JSON.stringify(await buildOpenworkRuntimeConfigObject(config, workspaceId));
}
