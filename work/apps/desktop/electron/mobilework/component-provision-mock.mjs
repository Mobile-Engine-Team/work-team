// 组件下发模拟器（dev/演示用，**仅** MOBILEWORK_COMPONENT_MOCK=1 时装配）。
//
// 为什么需要它：组件包要几百 MB、下载地址还没全配、云端版本接口也还没就绪，但渲染层的
// 三态 UI（下载中 / 版本过低更新中 / 失败重试）必须能真跑一遍。这个模块只替换
// component-service.mjs 里的 `provision` 注入点，其余全部走真实代码：
// 真实 IPC 通道、真实进度事件、真实的失败记录与重试、真实的版本文件写入。
//
// 环境变量：
//   MOBILEWORK_COMPONENT_MOCK=1                    打开模拟（缺省关）
//   MOBILEWORK_COMPONENT_MOCK_RESULT=ok|fail       模拟结果，缺省 ok
//   MOBILEWORK_COMPONENT_MOCK_FAIL_AT=60           失败发生在第几%（缺省 60）
//   MOBILEWORK_COMPONENT_MOCK_MS=6000              整段模拟耗时（缺省 6s）
//
// 注意：模拟"成功"会写一个**占位** soffice 入口文件，让 isComponentInstalled 变真；
// 它不能真转换文档。模拟模式只用于验证状态机与 UI，不用于功能验收。

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { COMPONENT_PROVISION_PHASES, componentEntryPath } from "./component-download.mjs";
import { writeInstalledVersion } from "./component-version.mjs";

/** 默认模拟耗时。 */
export const DEFAULT_MOCK_DURATION_MS = 6000;

function readBoolean(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "on" || text === "yes";
}

/** 模拟开关。 */
export function isComponentMockEnabled(env = process.env) {
  return readBoolean(env.MOBILEWORK_COMPONENT_MOCK);
}

/** 模拟结果与失败点。 */
export function resolveMockOutcome(env = process.env) {
  const raw = String(env.MOBILEWORK_COMPONENT_MOCK_RESULT ?? "ok").trim().toLowerCase();
  const failAtRaw = Number(env.MOBILEWORK_COMPONENT_MOCK_FAIL_AT ?? 60);
  const failAt = Number.isFinite(failAtRaw) ? Math.min(90, Math.max(1, Math.floor(failAtRaw))) : 60;
  return { fail: raw === "fail" || raw === "failed", failAt };
}

/** 模拟耗时（毫秒）。 */
export function resolveMockDuration(env = process.env) {
  const raw = Number(env.MOBILEWORK_COMPONENT_MOCK_MS ?? DEFAULT_MOCK_DURATION_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MOCK_DURATION_MS;
}

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * 模拟一次组件下发。签名与 component-download.mjs#provisionComponent 对齐，
 * 因此可以在 component-service.mjs 里直接替换。
 * @param {{
 *   componentsRoot: string,
 *   version?: string,
 *   log?: (line: string) => void,
 *   onProgress?: (event: { phase: string, percent: number | null, mode: string }) => void,
 *   env?: Record<string, string | undefined>,
 *   platform?: NodeJS.Platform,
 *   sleep?: (ms: number) => Promise<void>,
 * }} input
 */
export async function provisionComponentMock({
  componentsRoot,
  version = "",
  log = () => {},
  onProgress = () => {},
  env = process.env,
  platform = process.platform,
  sleep = defaultSleep,
}) {
  const duration = resolveMockDuration(env);
  const { fail, failAt } = resolveMockOutcome(env);
  // 更新态由本地是否已有组件决定：模拟器自己判断不了，交给调用方通过 env 指定。
  const mode = String(env.MOBILEWORK_COMPONENT_MOCK_MODE ?? "install").trim() === "update" ? "update" : "install";
  const stepMs = Math.max(10, Math.floor(duration / 90));
  const emit = (phase, percent) => onProgress({ phase, percent, mode });

  log(`[mock] 模拟下发开始：${mode}，耗时约 ${duration}ms，结果=${fail ? `失败（第 ${failAt}%）` : "成功"}`);
  emit(COMPONENT_PROVISION_PHASES.downloading, 0);
  for (let percent = 1; percent <= 90; percent += 1) {
    await sleep(stepMs);
    emit(COMPONENT_PROVISION_PHASES.downloading, percent);
    if (fail && percent >= failAt) {
      const reason = `模拟下载失败（MOBILEWORK_COMPONENT_MOCK_RESULT=fail，停在 ${percent}%）`;
      log(`[mock] ${reason}`);
      emit(COMPONENT_PROVISION_PHASES.failed, null);
      return { status: "failed", mode, reason };
    }
  }

  emit(COMPONENT_PROVISION_PHASES.extracting, 92);
  await sleep(Math.max(stepMs, 300));
  emit(COMPONENT_PROVISION_PHASES.installing, 98);

  // 写一个占位入口 + 版本文件，让 isComponentInstalled / 版本比对走真实读盘路径。
  const entry = componentEntryPath(componentsRoot, platform);
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(entry, "", "utf8");
  const writtenVersion = await writeInstalledVersion(dirname(dirname(entry)), version);

  emit(COMPONENT_PROVISION_PHASES.done, 100);
  log(`[mock] 模拟下发完成，占位入口=${entry}${writtenVersion ? `，版本=${writtenVersion}` : ""}`);
  return { status: "installed", mode, bytes: 0, version: writtenVersion };
}
