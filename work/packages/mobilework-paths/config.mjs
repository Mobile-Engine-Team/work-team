import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import {
  applyEdits,
  modify,
  parse as parseJsonc,
} from "jsonc-parser";

import { mobileCoderProjectDir, mobileworkConfigPath } from "./index.mjs";

// 「问一问」(Ask) 只读咨询模式 —— MobileWork 三档工作模式(问一问/做一做/想一想)
// 里的 Ask。opencode 默认只 advertise build/plan，没有 ask，缺了它「问一问」会在
// modeToAgent() 里回退到 plan，与「想一想」行为完全一致。这里预置一个只读 primary
// agent：禁用 write/edit/patch/bash、放行 read，opencode 会把它解析为
// edit/bash→deny、read→allow，让「问一问」真正只读、可读检索、不改文件不跑命令，
// 从而与「想一想(plan)」区分开。它通过两条路径落地：新 workspace 写入
// DEFAULT_CONFIG_TEMPLATE；已存在的配置由 ensureAskAgent() 幂等补注。用户仍可在
// 自己的 .mobile-coder/mobile-coder.jsonc 覆盖它。
const ASK_AGENT_CONFIG = {
  description: "只读咨询：回答问题、解释与检索，不修改文件、不运行命令。",
  mode: "primary",
  prompt:
    "你是「问一问」只读咨询助手。你可以阅读与检索工作区内容来回答问题、解释概念、给出建议，但严禁修改任何文件、运行任何命令或对系统做出更改。若任务确需修改文件或执行操作，请提示用户切换到「做一做」或「想一想」，不要自行尝试。",
  tools: { write: false, edit: false, patch: false, bash: false },
};

// 引擎侧记忆子系统关闭。两者都会在用户会话下自动 fork 内部子会话，属于后台实现细节：
// - `session_memory`：按 token 阈值（10K/5K）fork `session memory` 子会话维护会话笔记；
// - `auto_extract`：按记忆信号 fork `memory extraction` 子会话抽取跨会话记忆。
// 它们会出现在任务列表/会话树、消耗额外的模型调用与 MAF 送检，并且在本端判定轮次结束
// 之后继续产生归到父轮 msgId 的调用，导致积分读数与云端最终值不一致；产品明确暂不上线。
// `auto_dream` 依赖 `auto_extract` 且引擎默认已是 false，不重复声明。
//
// 生效方式：新工作区写入本模板；存量工作区不改写磁盘配置，由托管引擎的 inline 配置
// （`buildOpenworkRuntimeConfigObject` 产出的 `MOBILE_CODER_CONFIG_CONTENT`）注入同一份
// 值。inline 层优先于工作区文件，因此老工作区下一次引擎启动即被关闭，用户手改工作区
// 配置也无法重新打开。
export const ENGINE_MEMORY_DEFAULTS = {
  session_memory: false,
  auto_extract: false,
};

const DEFAULT_CONFIG_TEMPLATE = `${JSON.stringify(
  {
    $schema: "https://opencode.ai/config.json",
    agent: { ask: ASK_AGENT_CONFIG },
    memory: ENGINE_MEMORY_DEFAULTS,
  },
  null,
  2,
)}\n`;

/**
 * Inject the read-only 「问一问」 ask agent into an existing config that predates
 * it (or never had it), via a comment-preserving JSONC edit. No-op when the user
 * already defines `agent.ask`, when the file has parse errors, or when `agent`
 * is not an object — never clobber a hand-edited config. Any failure is swallowed
 * so agent injection can never break config resolution / engine startup.
 */
async function ensureAskAgent(configPath) {
  try {
    let text = await readFile(configPath, "utf8");
    const errors = [];
    const parsed = text.trim() ? parseJsonc(text, errors, { allowTrailingComma: true }) : {};
    if (errors.length > 0 || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    if ("agent" in parsed) {
      const section = parsed.agent;
      if (!section || typeof section !== "object" || Array.isArray(section) || "ask" in section) return;
    }
    if (!text.trim()) text = "{}";
    const edits = modify(text, ["agent", "ask"], ASK_AGENT_CONFIG, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    });
    const next = applyEdits(text, edits);
    if (next !== text) await writeFile(configPath, next, "utf8");
  } catch {
    // Best-effort only.
  }
}

/** Inject the read-only 「问一问」 ask agent MobileWork guarantees in every
 * workspace config. Shared skills use OpenCode's global discovery directory,
 * so this must never add or rewrite workspace `skills.paths`. */
async function ensureConfigDefaults(configPath) {
  await ensureAskAgent(configPath);
}

/** 只准备新安装的原生工作区配置；旧文件留在原地，不读取或迁移。 */
export async function ensureMobileworkConfig(workspaceRoot) {
  const root = String(workspaceRoot ?? "").trim();
  if (!root) throw new Error("workspaceRoot is required");
  const configPath = mobileworkConfigPath(root);
  await mkdir(mobileCoderProjectDir(root), { recursive: true });
  if (!existsSync(configPath)) await writeFile(configPath, DEFAULT_CONFIG_TEMPLATE, "utf8");
  await ensureConfigDefaults(configPath);
  return configPath;
}

/** 受管引擎使用新工作区配置，不按旧技能配置回退到历史目录。 */
export async function ensureMobileworkRuntimeConfig(workspaceRoot) {
  return ensureMobileworkConfig(workspaceRoot);
}
