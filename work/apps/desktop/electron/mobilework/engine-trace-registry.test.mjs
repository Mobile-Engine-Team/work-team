import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  ENGINE_TRACE_REGISTRY_ENV,
  ENGINE_TRACE_REGISTRY_MAX_BYTES,
  getEngineTraceRegistryPath,
  initEngineTraceRegistry,
  readEngineTraceparent,
} from "./engine-trace-registry.mjs";

const T1 = "4bf92f3577b34da6a3ce929d0e0e4736";
const T2 = "0af7651916cd43dd8448eb211c80319c";
const S1 = "00f067aa0ba902b7";
const S2 = "b7ad6b7169203331";
const TP1 = `00-${T1}-${S1}-01`;
const TP2 = `00-${T2}-${S2}-01`;

/** @type {string[]} */
const tempDirs = [];
let registryFile = "";

/**
 * 一条 registry NDJSON 记录（写入侧由 patch 的 OTEL 插件追加）。
 * @param {unknown} entry
 */
function line(entry) {
  return `${JSON.stringify(entry)}\n`;
}

/** 创建空的 registry 文件（随后用 initEngineTraceRegistry 接管生命周期）。 */
function makeRegistryFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mobilework-engine-trace-"));
  tempDirs.push(dir);
  registryFile = path.join(dir, "engine-trace-registry.ndjson");
  writeFileSync(registryFile, "", "utf8");
  return registryFile;
}

/** 模拟引擎侧插件向同一 NDJSON 追加记录。 */
function appendRegistry(contents) {
  writeFileSync(registryFile, `${readFileSync(registryFile, "utf8")}${contents}`, "utf8");
}

afterEach(() => {
  // 重置模块级路径与读取缓存（生产上只由 main.mjs 在应用启动时调用一次）。
  initEngineTraceRegistry("");
  for (const dir of tempDirs) rmSync(dir, { force: true, recursive: true });
  tempDirs.length = 0;
  registryFile = "";
});

describe("engine trace registry 桌面读取侧", () => {
  it("路径为空/未初始化时读取 fail-open 返回 null", () => {
    assert.equal(initEngineTraceRegistry(""), false);
    assert.equal(getEngineTraceRegistryPath(), null);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), null);
    assert.equal(readEngineTraceparent(undefined), null);
  });

  it("init 清空上一次运行留下的条目并锁定路径；再次 init 也作废读取缓存", () => {
    const file = makeRegistryFile();
    writeFileSync(file, line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }), "utf8");

    assert.equal(initEngineTraceRegistry(file), true);
    assert.equal(getEngineTraceRegistryPath(), file);
    assert.equal(readFileSync(file, "utf8"), "");
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), null);

    // 缓存建立后再 init（= 应用重启语义）：旧内容不会从缓存复活。
    appendRegistry(line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 }));
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP2);
    initEngineTraceRegistry(file);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), null);
  });

  it("按 session + run 精确匹配；缺 run 时回退同 session 最新一条", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry(line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }));
    appendRegistry(line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 }));
    appendRegistry(line({ s: "ses_b", r: "run_3", tp: TP1, at: 3 }));

    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "run_1" }), TP1);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP2);
    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "call_unknown" }), TP2);
    assert.equal(readEngineTraceparent({ session_id: "ses_b", run_id: "run_3" }), TP1);
  });

  it("坏行/坏 traceparent/未知 session 返回 null，且不阻断后续合法条目", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry("not-json\n");
    appendRegistry(line({ s: "ses_a", r: "run_1", tp: "00-not-a-traceparent", at: 1 }));

    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "run_1" }), null);
    assert.equal(readEngineTraceparent({ session_id: "ses_x" }), null);

    appendRegistry(line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 }));
    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "run_1" }), TP2);
  });

  it("Extensions 形状不对时 fail-open（非对象/数组/非字符串 session）", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry(line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }));

    assert.equal(readEngineTraceparent(null), null);
    assert.equal(readEngineTraceparent("ses_a"), null);
    assert.equal(readEngineTraceparent(["ses_a"]), null);
    assert.equal(readEngineTraceparent({ session_id: 123 }), null);
    assert.equal(readEngineTraceparent({ session_id: "" }), null);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP1);
  });

  it("追加条目后（size 变化）下一次读取立即生效（缓存失效）", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry(line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }));
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP1);

    appendRegistry(line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 }));
    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "run_2" }), TP2);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP2);
  });

  it("同尺寸改写后 mtime 变化也能重建缓存（mtime 参与缓存键）", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    const first = line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 });
    const second = line({ s: "ses_a", r: "run_1", tp: TP2, at: 1 });
    assert.equal(first.length, second.length);

    writeFileSync(file, first, "utf8");
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP1);

    writeFileSync(file, second, "utf8");
    const bumped = new Date(Date.now() + 2_000);
    utimesSync(file, bumped, bumped);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP2);
  });

  it("文件被删除/读失败时 fail-open 返回 null，重建后恢复", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry(line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }));
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP1);

    rmSync(file);
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), null);

    writeFileSync(file, line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 }), "utf8");
    assert.equal(readEngineTraceparent({ session_id: "ses_a" }), TP2);
  });

  it("文件超过读取上限时只读尾部：最新 run 仍可命中，头部老条目不再参与", () => {
    const file = makeRegistryFile();
    initEngineTraceRegistry(file);
    appendRegistry(line({ s: "ses_head", r: "run_head", tp: TP1, at: 1 }));

    // 用无关 session 的合法行把文件撑过读取上限。
    const filler = line({ s: "ses_filler", r: "run_filler", tp: TP1, at: 2 });
    const repeats = Math.ceil((ENGINE_TRACE_REGISTRY_MAX_BYTES + 1024) / filler.length);
    appendRegistry(filler.repeat(repeats));
    appendRegistry(line({ s: "ses_a", r: "run_tail", tp: TP2, at: 3 }));
    assert.ok(statSync(file).size > ENGINE_TRACE_REGISTRY_MAX_BYTES);

    assert.equal(readEngineTraceparent({ session_id: "ses_head", run_id: "run_head" }), null);
    assert.equal(readEngineTraceparent({ session_id: "ses_a", run_id: "run_tail" }), TP2);
    // 上限按 2 MiB 口径（与写入侧容量兜底同值）。
    assert.equal(ENGINE_TRACE_REGISTRY_MAX_BYTES, 2 * 1024 * 1024);
  });

  it("ENGINE_TRACE_REGISTRY_ENV re-export 与引擎侧 env 键一致", () => {
    assert.equal(ENGINE_TRACE_REGISTRY_ENV, "MW_ENGINE_TRACE_REGISTRY");
  });
});
