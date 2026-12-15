import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WorkbenchError } from "./upstream.js";

const choices = {
  theme: ["system", "light", "dark"],
  language: ["简体中文", "English"],
  close: ["退出", "保留窗口"],
};
const switches = [
  "guard",
  "fileProtection",
  "modelProtection",
  "autoLaunch",
  "daemonAutoStart",
  "daemonAutoStop",
  "messageSound",
  "daemonAutoMaintain",
];
const providerKinds = new Set(["openai", "anthropic", "dashscope", "custom"]);
const emptyCatalog = { providers: [], models: [] };
const defaults = {
  daemonStartupPolicy: 1,
  version: 0,
  theme: "light",
  language: "简体中文",
  close: "退出",
  chatSize: 15,
  answerPreviewHeight: 600,
  composerMaxChars: 16000,
  models: [],
  modelCatalog: emptyCatalog,
  guard: true,
  fileProtection: true,
  modelProtection: true,
  autoLaunch: false,
  daemonAutoStart: true,
  daemonAutoStop: false,
  daemonAutoMaintain: true,
  messageSound: true,
};
const answerPreviewHeights = new Set([0, 400, 600, 900]);
const composerMaxCharLimits = new Set([8000, 16000, 32000, 64000]);

function textField(value, max, label) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > max) return null;
  return trimmed;
}

function normalizeCatalog(input) {
  if (input == null) return structuredClone(emptyCatalog);
  if (typeof input !== "object" || Array.isArray(input))
    throw new WorkbenchError(422, "模型目录格式无效");
  const providersIn = input.providers;
  const modelsIn = input.models;
  if (!Array.isArray(providersIn) || !Array.isArray(modelsIn))
    throw new WorkbenchError(422, "模型目录格式无效");
  if (providersIn.length > 50 || modelsIn.length > 200)
    throw new WorkbenchError(422, "模型目录条目过多");
  const providers = [];
  const providerIds = new Set();
  for (const row of providersIn) {
    if (!row || typeof row !== "object")
      throw new WorkbenchError(422, "供应商条目无效");
    const id = textField(row.id, 64, "供应商 ID");
    const name = textField(row.name, 64, "供应商名称");
    const kind = row.kind;
    const baseUrl = textField(row.baseUrl, 300, "Base URL");
    if (!id || !name || !providerKinds.has(kind) || !baseUrl)
      throw new WorkbenchError(422, "供应商字段无效");
    if (providerIds.has(id)) throw new WorkbenchError(422, "供应商 ID 重复");
    if (typeof row.apiKey !== "string" || [...row.apiKey].length > 512)
      throw new WorkbenchError(422, "API Key 无效");
    providerIds.add(id);
    providers.push({
      id,
      name,
      kind,
      baseUrl,
      apiKey: row.apiKey.trim(),
    });
  }
  const models = [];
  const modelIds = new Set();
  for (const row of modelsIn) {
    if (!row || typeof row !== "object")
      throw new WorkbenchError(422, "模型条目无效");
    const id = textField(row.id, 64, "模型记录 ID");
    const name = textField(row.name, 64, "模型名称");
    const providerId = textField(row.providerId, 64, "供应商");
    const modelId = textField(row.modelId, 120, "模型 ID");
    if (!id || !name || !providerId || !modelId)
      throw new WorkbenchError(422, "模型字段无效");
    if (!providerIds.has(providerId))
      throw new WorkbenchError(422, "模型引用了不存在的供应商");
    if (typeof row.enabled !== "boolean")
      throw new WorkbenchError(422, "模型启用状态无效");
    if (modelIds.has(id)) throw new WorkbenchError(422, "模型记录 ID 重复");
    const duplicate = models.some(
      (m) =>
        m.providerId === providerId &&
        m.modelId.toLowerCase() === modelId.toLowerCase(),
    );
    if (duplicate) throw new WorkbenchError(422, "同一供应商下模型 ID 重复");
    modelIds.add(id);
    models.push({ id, name, providerId, modelId, enabled: row.enabled });
  }
  if (
    new Set(providers.map((p) => p.name.toLowerCase())).size !== providers.length
  )
    throw new WorkbenchError(422, "供应商名称重复");
  return { providers, models };
}

export function devicePreferences(directory) {
  const name = join(directory, "device-preferences.json");
  let pending = Promise.resolve();
  async function read() {
    try {
      const saved = JSON.parse(await readFile(name, "utf8"));
      // Older settings saved the old false default even when only appearance
      // changed. Migrate that implicit choice once; keep future explicit opt-outs.
      const merged = {
        ...defaults,
        ...saved,
        theme: "light",
        daemonAutoStart:
          saved.daemonStartupPolicy === 1 ? saved.daemonAutoStart : true,
        daemonStartupPolicy: 1,
        daemonAutoMaintain:
          typeof saved.daemonAutoMaintain === "boolean"
            ? saved.daemonAutoMaintain
            : true,
      };
      try {
        merged.modelCatalog = normalizeCatalog(saved.modelCatalog);
      } catch {
        merged.modelCatalog = structuredClone(emptyCatalog);
      }
      return merged;
    } catch (error) {
      if (error.code === "ENOENT") return { ...defaults, modelCatalog: structuredClone(emptyCatalog) };
      throw error;
    }
  }
  function save(input) {
    const next = pending.then(async () => {
      const current = await read();
      if (current.version !== input.version)
        throw new WorkbenchError(409, "设备偏好已更新，请重新打开设置。");
      const value = { ...current, version: current.version + 1 };
      for (const [key, allowed] of Object.entries(choices)) {
        if (!allowed.includes(input[key]))
          throw new WorkbenchError(422, "无效的设备选项");
        value[key] = key === "theme" ? "light" : input[key];
      }
      for (const key of switches) {
        if (typeof input[key] !== "boolean")
          throw new WorkbenchError(422, "无效的设备开关");
        value[key] = key === "theme" ? "light" : input[key];
      }
      if (
        !Number.isInteger(input.chatSize) ||
        input.chatSize < 12 ||
        input.chatSize > 24
      )
        throw new WorkbenchError(422, "字号应为 12–24");
      value.chatSize = input.chatSize;
      if (!answerPreviewHeights.has(input.answerPreviewHeight))
        throw new WorkbenchError(422, "折叠高度无效");
      value.answerPreviewHeight = input.answerPreviewHeight;
      if (!composerMaxCharLimits.has(input.composerMaxChars))
        throw new WorkbenchError(422, "输入字数上限无效");
      value.composerMaxChars = input.composerMaxChars;
      if (
        !Array.isArray(input.models) ||
        input.models.length > 100 ||
        input.models.some(
          (m) =>
            typeof m !== "string" || !m.trim() || [...m.trim()].length > 64,
        )
      )
        throw new WorkbenchError(422, "请输入 1–64 字的模型样例名称");
      value.models = input.models.map((m) => m.trim());
      if (
        new Set(value.models.map((m) => m.toLowerCase())).size !==
        value.models.length
      )
        throw new WorkbenchError(422, "模型样例名称重复");
      value.modelCatalog = normalizeCatalog(
        input.modelCatalog ?? current.modelCatalog,
      );
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temp = name + "." + randomUUID();
      await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
      await rename(temp, name);
      return value;
    });
    pending = next.catch(() => {});
    return next;
  }
  return { read, save };
}
