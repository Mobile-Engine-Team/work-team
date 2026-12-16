import path from "node:path";
import { readFile, rename } from "node:fs/promises";
import { parse } from "jsonc-parser";
import { enqueueModelProjection, modelLedgerPath, readModelLedger, writeFileAtomic } from "./model-projection.mjs";

function mergeConfig(base, overlay) {
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!object(base) || !object(overlay)) return overlay;
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(overlay)])].map(key => [
    key, Object.hasOwn(overlay, key) ? mergeConfig(base[key], overlay[key]) : base[key],
  ]));
}

async function readConfig(file) {
  let text;
  try { text = await readFile(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const errors = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`模型配置无法解析：${file}`);
  }
  return value;
}

/** 将旧投影及属主台账一次性迁入引擎原生监听目录，保留其他原生配置。 */
export function migrateNativeModelConfig({ legacyPath, providersPath }) {
  return enqueueModelProjection(async () => {
    if (path.resolve(legacyPath) === path.resolve(providersPath)) return;
    const legacy = await readConfig(legacyPath);
    if (legacy === null) return;
    const native = await readConfig(providersPath);
    const legacyLedger = await readModelLedger(legacyPath);
    const nativeLedger = await readModelLedger(providersPath);
    // 旧投影原经 MOBILE_CODER_CONFIG 加载，优先级高于原生全局配置；迁移保持该顺序。
    const merged = mergeConfig(native ?? {}, legacy);
    const entries = { ...nativeLedger.entries };
    for (const id of Object.keys(legacy.provider ?? {})) {
      delete entries[id];
      if (legacyLedger.entries[id]) entries[id] = legacyLedger.entries[id];
    }
    await writeFileAtomic(modelLedgerPath(providersPath), JSON.stringify({ ...legacyLedger, entries }, null, 2) + "\n");
    await writeFileAtomic(providersPath, JSON.stringify(merged, null, 2) + "\n");
    // 原文件归档是提交点。中途失败可重入；后续正常投影只会在本事务完成后运行。
    await rename(legacyPath, `${legacyPath}.migrated`);
  });
}
