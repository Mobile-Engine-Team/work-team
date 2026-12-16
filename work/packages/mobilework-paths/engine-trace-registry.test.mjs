import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  ENGINE_TRACE_REGISTRY_ENV,
  findRunTraceparent,
  isValidTraceparent,
  parseTraceparent,
} from "./engine-trace-registry.mjs";

const T1 = "4bf92f3577b34da6a3ce929d0e0e4736";
const T2 = "0af7651916cd43dd8448eb211c80319c";
const S1 = "00f067aa0ba902b7";
const S2 = "b7ad6b7169203331";
const TP1 = `00-${T1}-${S1}-01`;
const TP2 = `00-${T2}-${S2}-01`;

function line(entry) {
  return `${JSON.stringify(entry)}\n`;
}

describe("engine trace registry 读取", () => {
  it("优先 (session, run) 精确匹配；run 缺失时取同 session 最新一条", () => {
    const raw =
      line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 })
      + line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 })
      + line({ s: "ses_b", r: "run_3", tp: TP1, at: 3 });
    assert.equal(findRunTraceparent(raw, { session_id: "ses_a", run_id: "run_1" }), TP1);
    assert.equal(findRunTraceparent(raw, { session_id: "ses_a" }), TP2);
    assert.equal(findRunTraceparent(raw, { session_id: "ses_b", run_id: "run_3" }), TP1);
    // 精确 run 不存在：回退同 session 最新一条。
    assert.equal(findRunTraceparent(raw, { session_id: "ses_a", run_id: "missing" }), TP2);
  });

  it("子会话别名（r 为空、指向父任务 traceparent）按 session 回退可命中", () => {
    const raw =
      line({ s: "ses_parent", r: "run_parent", tp: TP1, at: 1 })
      + line({ s: "ses_child", r: "", tp: TP1, at: 2 });
    assert.equal(findRunTraceparent(raw, { session_id: "ses_child", run_id: "run_child" }), TP1);
    assert.equal(findRunTraceparent(raw, { session_id: "ses_child" }), TP1);
  });

  it("坏行/未知 session/缺 session 一律返回 null", () => {
    const raw = "not-json\n" + line({ s: "ses_a", r: "run_1", tp: TP1, at: 1 });
    assert.equal(findRunTraceparent(raw, undefined), null);
    assert.equal(findRunTraceparent(raw, { session_id: "ses_x" }), null);
    assert.equal(findRunTraceparent("", { session_id: "ses_a" }), null);
  });

  it("非法/缺失 traceparent 的条目被跳过（条目不参与匹配，也不中断后续）", () => {
    const raw =
      line({ s: "ses_a", r: "run_1", tp: "xyz", at: 1 })
      + line({ s: "ses_a", r: "run_2", tp: TP2, at: 2 });
    assert.equal(findRunTraceparent(raw, { session_id: "ses_a", run_id: "run_1" }), TP2);
    assert.equal(
      findRunTraceparent(line({ s: "ses_a", r: "run_1", tp: "xyz", at: 1 }), { session_id: "ses_a" }),
      null,
    );
  });

  it("traceparent 校验是严格 W3C 形态（大写/长度/版本不合法都拒绝）", () => {
    assert.equal(isValidTraceparent(TP1), true);
    assert.equal(isValidTraceparent(TP1.toUpperCase()), false);
    assert.equal(isValidTraceparent(`01-${T1}-${S1}-01`), false);
    assert.equal(isValidTraceparent(`00-${T1}-${S1}`), false);
    assert.equal(isValidTraceparent(undefined), false);
  });

  it("parseTraceparent 把 W3C 头解析成 span context；非法形态返回 null", () => {
    assert.deepEqual(parseTraceparent(TP1), {
      traceId: T1,
      spanId: S1,
      traceFlags: 1,
      isRemote: true,
    });
    assert.equal(parseTraceparent(TP1.toUpperCase()), null);
    assert.equal(parseTraceparent("01-" + T1 + "-" + S1 + "-01"), null);
    assert.equal(parseTraceparent(undefined), null);
  });

  it("env 键名与引擎侧/桌面侧注入的键一致", () => {
    assert.equal(ENGINE_TRACE_REGISTRY_ENV, "MW_ENGINE_TRACE_REGISTRY");
  });
});
