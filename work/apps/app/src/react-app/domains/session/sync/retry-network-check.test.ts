import { describe, expect, test } from "bun:test";

import { classifyRetryNetworkCheck } from "./retry-policy";
import {
  claimRetryNetworkCheck,
  noteRetrySequenceStart,
  resetRetryNetworkCheck,
  retryNetworkCheckKey,
  retrySequenceSince,
} from "./retry-network-check";

const OFFICE_TARGET = "http://172.16.251.159:9070";
const INTERNET_TARGET = "http://www.msftconnecttest.com/connecttest.txt";

describe("classifyRetryNetworkCheck —— 重试阈值处网络检测判定", () => {
  test("内网不可达(公网可达)→ unreachable/office,目标是内网 origin", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: false, target: OFFICE_TARGET },
      internet: { reachable: true, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "unreachable", reason: "office", target: OFFICE_TARGET });
  });

  test("内网与公网均不可达 → unreachable/both", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: false, target: OFFICE_TARGET },
      internet: { reachable: false, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "unreachable", reason: "both", target: OFFICE_TARGET });
  });

  test("内网探测不可用(skipped)+ 公网不可达 → unreachable/internet", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: null, target: null },
      internet: { reachable: false, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "unreachable", reason: "internet", target: INTERNET_TARGET });
  });

  test("内网可达 + 公网不可达 → reachable(公网断开不影响内网模型)", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: true, target: OFFICE_TARGET },
      internet: { reachable: false, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "reachable" });
  });

  test("内网可达 + 公网可达 → reachable", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: true, target: OFFICE_TARGET },
      internet: { reachable: true, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "reachable" });
  });

  test("内网探测不可用 + 公网可达 → reachable", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: null, target: null },
      internet: { reachable: true, target: INTERNET_TARGET },
    });
    expect(verdict).toEqual({ kind: "reachable" });
  });

  test("两个探测都不可用(非桌面端)→ skip,不干预", () => {
    const verdict = classifyRetryNetworkCheck({
      office: { reachable: null, target: null },
      internet: { reachable: null, target: null },
    });
    expect(verdict).toEqual({ kind: "skip" });
  });
});

describe("retry-network-check 每轮一次的守卫", () => {
  test("同一 key 只能 claim 一次,reset 后可重新 claim", () => {
    const key = retryNetworkCheckKey("ws_guard", "ses_guard");
    resetRetryNetworkCheck(key);
    expect(claimRetryNetworkCheck(key)).toBe(true);
    expect(claimRetryNetworkCheck(key)).toBe(false);
    resetRetryNetworkCheck(key);
    expect(claimRetryNetworkCheck(key)).toBe(true);
    resetRetryNetworkCheck(key);
  });

  test("不同会话的 key 互不影响", () => {
    const a = retryNetworkCheckKey("ws_guard", "ses_a");
    const b = retryNetworkCheckKey("ws_guard", "ses_b");
    resetRetryNetworkCheck(a);
    resetRetryNetworkCheck(b);
    expect(claimRetryNetworkCheck(a)).toBe(true);
    expect(claimRetryNetworkCheck(b)).toBe(true);
    resetRetryNetworkCheck(a);
    resetRetryNetworkCheck(b);
  });
});

describe("重试序列起点跟踪（掐流归因的 since 窗口）", () => {
  test("未见 retry 时 since 为 null；note 后返回带提前量的起点", () => {
    const key = retryNetworkCheckKey("ws_guard", "ses_since");
    resetRetryNetworkCheck(key);
    expect(retrySequenceSince(key)).toBeNull();
    noteRetrySequenceStart(key, 100_000);
    expect(retrySequenceSince(key)).toBe(100_000 - 15_000);
    resetRetryNetworkCheck(key);
  });

  test("note 幂等：只记首个 retry 的时间", () => {
    const key = retryNetworkCheckKey("ws_guard", "ses_idem");
    resetRetryNetworkCheck(key);
    noteRetrySequenceStart(key, 100_000);
    noteRetrySequenceStart(key, 200_000);
    expect(retrySequenceSince(key)).toBe(100_000 - 15_000);
    resetRetryNetworkCheck(key);
    expect(retrySequenceSince(key)).toBeNull();
  });
});
