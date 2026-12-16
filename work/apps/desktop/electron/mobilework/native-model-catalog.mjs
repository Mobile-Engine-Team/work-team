import { readFile } from "node:fs/promises";
import path from "node:path";
import { MOBILE_CODER_DATA_DIR_NAME } from "@openwork/mobilework-paths";
import { parse } from "jsonc-parser";

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {string} file @param {boolean} jsonc */
async function readObject(file, jsonc) {
  let content;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    // 不透传文件路径或解析器可能包含凭据的异常原文。
    throw new Error("Native model catalog file could not be read");
  }
  try {
    const errors = [];
    const value = jsonc ? parse(content, errors, { allowTrailingComma: true }) : JSON.parse(content);
    if (errors.length || !isRecord(value)) throw new Error();
    return value;
  } catch {
    throw new Error("Native model catalog file is invalid");
  }
}

const nativeProviders = [
  { id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", authType: "oauth" },
  { id: "zhipuai-coding-plan", name: "Zhipu AI Coding Plan", npm: "@ai-sdk/openai-compatible", authType: "api" },
];

function configuredOptions(configs, nativeProvider) {
  /** @type {Map<string, string>} */
  const models = new Map();
  let providerName = nativeProvider.name;
  let providerNpm;
  let enabled;
  let disabled;
  let whitelist;
  let blacklist;
  for (const config of configs) {
    if (config.enabled_providers !== undefined) enabled = config.enabled_providers;
    if (config.disabled_providers !== undefined) disabled = config.disabled_providers;
    const provider = isRecord(config.provider) ? config.provider[nativeProvider.id] : undefined;
    if (!isRecord(provider)) continue;
    if (typeof provider.name === "string" && provider.name.trim()) providerName = provider.name;
    if (provider.npm !== undefined) providerNpm = provider.npm;
    if (provider.whitelist !== undefined) whitelist = provider.whitelist;
    if (provider.blacklist !== undefined) blacklist = provider.blacklist;
    if (!isRecord(provider.models)) continue;
    for (const [modelID, model] of Object.entries(provider.models)) {
      if (!isRecord(model)) throw new Error("Native model catalog model is invalid");
      // 配置键才是选择器的模型 ID；model.id 可以是多个 fast 别名共用的 API ID。
      models.set(modelID, typeof model.name === "string" && model.name.trim()
        ? model.name : models.get(modelID) ?? modelID);
    }
  }
  for (const list of [enabled, disabled, whitelist, blacklist]) {
    if (list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== "string"))) {
      throw new Error("Native model catalog filter is invalid");
    }
  }
  if ((providerNpm !== undefined && providerNpm !== nativeProvider.npm)
    || (Array.isArray(disabled) && disabled.includes(nativeProvider.id))
    || (Array.isArray(enabled) && !enabled.includes(nativeProvider.id))
    || models.size === 0) return [];
  return [...models].filter(([modelID]) =>
    (!Array.isArray(whitelist) || whitelist.includes(modelID))
    && (!Array.isArray(blacklist) || !blacklist.includes(modelID)),
  ).map(([modelID, title]) => ({ providerID: nativeProvider.id, modelID, title, providerName }));
}

/**
 * 仅补充当前运行环境显式声明的 OpenAI OAuth / 智谱 Coding Plan 模型。
 * 目录由主进程注入，不读取其他环境、不投影模型、不启动引擎；
 * 凭据仅在此判断是否已配置，可见不代表认证或模型调用已验证。
 * @param {{ opencodeConfigDir: string, xdgDataHome: string }} runtimePaths
 */
export async function readNativeModelCatalog(runtimePaths) {
  const configs = await Promise.all(["config.json", "opencode.json", "opencode.jsonc"].map(
    (filename) => readObject(path.join(runtimePaths.opencodeConfigDir, filename), true),
  ));
  const candidates = nativeProviders.map((provider) => ({ provider, options: configuredOptions(configs, provider) }));
  if (candidates.every((candidate) => candidate.options.length === 0)) return [];
  const authStore = await readObject(path.join(runtimePaths.xdgDataHome, MOBILE_CODER_DATA_DIR_NAME, "auth.json"), false);
  return candidates.flatMap(({ provider, options }) => {
    const auth = authStore[provider.id];
    if (!isRecord(auth) || auth.type !== provider.authType) return [];
    const configured = provider.authType === "oauth"
      ? typeof auth.refresh === "string" && Boolean(auth.refresh.trim())
        && typeof auth.access === "string" && Boolean(auth.access.trim())
      : typeof auth.key === "string" && Boolean(auth.key.trim());
    return configured ? options : [];
  });
}
