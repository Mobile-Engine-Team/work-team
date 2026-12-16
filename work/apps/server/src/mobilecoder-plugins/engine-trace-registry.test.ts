import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ENGINE_TRACE_REGISTRY_ENV,
  findRunTraceparent,
  readRunTraceparent,
} from "./engine-trace-registry.js";
// 共享实现（唯一事实来源）：本模块只保留 env -> 文件原文的 fs 壳，解析/校验/匹配
// 必须完全委托 @openwork/mobilework-paths/engine-trace-registry（桌面主进程读侧同源）。
import { findRunTraceparent as sharedFindRunTraceparent } from "@openwork/mobilework-paths/engine-trace-registry";

const TP1 = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const TP2 = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

function line(entry: Record<string, unknown>): string {
  return `${JSON.stringify(entry)}\n`;
}

describe("engine trace registry 读取", () => {
  test("优先 (session, run) 精确匹配；run 缺失/不存在时取同 session 最新一条", () => {
    // 写侧格式（pnpm patch）：traceparent 由 OTel W3C propagator 生成，读侧原样透传。
    const raw =
      line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 })
      + line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 })
      + line({ s: "ses_b", r: "run_3", tp: TP1, at: 3 });
    expect(findRunTraceparent(raw, { session_id: "ses_a", run_id: "run_1" })).toBe(TP1);
    expect(findRunTraceparent(raw, { session_id: "ses_a" })).toBe(TP2);
    expect(findRunTraceparent(raw, { session_id: "ses_b", run_id: "run_3" })).toBe(TP1);
    // 精确 run 不存在：回退同 session 最新一条（tool 类送检 run_id 可能是 callID）。
    expect(findRunTraceparent(raw, { session_id: "ses_a", run_id: "missing" })).toBe(TP2);
  });

  test("坏行/未知 session/缺 session 一律返回 null", () => {
    const raw = "not-json\n" + line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 });
    expect(findRunTraceparent(raw, undefined)).toBeNull();
    expect(findRunTraceparent(raw, { session_id: "ses_x" })).toBeNull();
    expect(findRunTraceparent("", { session_id: "ses_a" })).toBeNull();
  });

  test("非法/缺失 traceparent 的条目被跳过（不参与匹配，也不中断后续条目）", () => {
    const raw =
      line({ s: "ses_a", r: "run_1", tp: "xyz", at: 1 })
      + line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 });
    expect(findRunTraceparent(raw, { session_id: "ses_a", run_id: "run_1" })).toBe(TP2);
    expect(
      findRunTraceparent(line({ s: "ses_a", r: "run_1", tp: "xyz", at: 1 }), { session_id: "ses_a" }),
    ).toBeNull();
    // 大写/非 00 版本等非标准形态一律拒绝（读侧只透传合法 W3C traceparent）。
    expect(findRunTraceparent(line({ s: "ses_a", r: "run_1", tp: TP1.toUpperCase(), at: 1 }), { session_id: "ses_a" })).toBeNull();
  });

  test("旧格式 {t,p,f}（手拼 traceparent 口径）不再被识别", () => {
    const raw = line({ s: "ses_a", r: "run_1", t: "4bf92f3577b34da6a3ce929d0e0e4736", p: "00f067aa0ba902b7", f: 1, at: 1 });
    expect(findRunTraceparent(raw, { session_id: "ses_a", run_id: "run_1" })).toBeNull();
  });

  test("readRunTraceparent：env 未配置/文件不存在时 fail-open 返回 null", () => {
    expect(readRunTraceparent({}, { session_id: "ses_a" })).toBeNull();
    expect(readRunTraceparent({ [ENGINE_TRACE_REGISTRY_ENV]: "/nonexistent/registry.ndjson" }, { session_id: "ses_a" })).toBeNull();
  });

  test("readRunTraceparent：从 env 指向的文件读取 {s,r,tp,at} 条目", () => {
    const dir = mkdtempSync(join(tmpdir(), "mw-engine-trace-"));
    const file = join(dir, "engine-trace-registry.ndjson");
    writeFileSync(file, line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 }), "utf8");
    expect(readRunTraceparent({ [ENGINE_TRACE_REGISTRY_ENV]: file }, { session_id: "ses_a", run_id: "run_1" }))
      .toBe(TP1);
  });

  test("匹配/校验完全委托共享实现（单一事实来源）", () => {
    expect(findRunTraceparent).toBe(sharedFindRunTraceparent);
    expect(ENGINE_TRACE_REGISTRY_ENV).toBe("MW_ENGINE_TRACE_REGISTRY");
  });
});
