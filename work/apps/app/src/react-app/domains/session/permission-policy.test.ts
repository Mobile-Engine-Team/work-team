/**
 * 策略层契约（SRS v1.1 4.1.7 / 4.1.8 / R-09）：
 * - L0/L1 恒放行；L2/L3 在默认档弹卡、完全访问档放行（产品 20261027 确认）；
 * - 会话级授权接受 L2/L3（产品 20261027 确认）；
 * - 档位只活在进程内（重启后默认）。
 */
import { afterEach, describe, expect, test } from "bun:test";

import {
  registerSessionParent,
  resetSessionParentRegistry,
} from "@/app/lib/session-parent-registry";
import {
  __resetPermissionPolicyForTest,
  clearSessionPermissionPolicy,
  decidePermissionDisposition,
  getSessionGrants,
  getSessionPermissionMode,
  getSessionPermissionModeState,
  grantSessionCategory,
  resolvePermissionModeForRequest,
  setSessionPermissionMode,
  subscribePermissionPolicy,
} from "./permission-policy";

const WS = "ws_policy";
const SES = "ses_policy";

afterEach(() => {
  __resetPermissionPolicyForTest();
  resetSessionParentRegistry();
});

describe("处置矩阵", () => {
  test("L0/L1 恒放行", () => {
    for (const level of ["L0", "L1"]) {
      expect(
        decidePermissionDisposition({
          level,
          categoryKey: "k",
          mode: "default",
          grants: new Set(),
        }),
      ).toBe("auto");
    }
  });

  test("L2：默认档确认、完全访问放行、同类授权放行", () => {
    const key = "bash|L2|download|workspace";
    expect(
      decidePermissionDisposition({ level: "L2", categoryKey: key, mode: "default", grants: new Set() }),
    ).toBe("card");
    expect(
      decidePermissionDisposition({ level: "L2", categoryKey: key, mode: "full", grants: new Set() }),
    ).toBe("auto");
    expect(
      decidePermissionDisposition({ level: "L2", categoryKey: key, mode: "default", grants: new Set([key]) }),
    ).toBe("auto");
  });

  test("L3：默认档仍确认；完全访问或已授权时放行", () => {
    const key = "bash|L3|path|outside";
    expect(
      decidePermissionDisposition({ level: "L3", categoryKey: key, mode: "default", grants: new Set() }),
    ).toBe("card_high_risk");
    expect(
      decidePermissionDisposition({ level: "L3", categoryKey: key, mode: "full", grants: new Set() }),
    ).toBe("auto");
    expect(
      decidePermissionDisposition({ level: "L3", categoryKey: key, mode: "default", grants: new Set([key]) }),
    ).toBe("auto");
  });
});

describe("会话级授权", () => {
  test("接受 L2/L3；L0/L1 不需要授权而拒绝", () => {
    expect(grantSessionCategory(WS, SES, { level: "L2", categoryKey: "a" })).toBe(true);
    expect(grantSessionCategory(WS, SES, { level: "L3", categoryKey: "b" })).toBe(true);
    expect(grantSessionCategory(WS, SES, { level: "L1", categoryKey: "c" })).toBe(false);
    expect([...getSessionGrants(WS, SES)]).toEqual(["a", "b"]);
  });

  test("授权按会话隔离", () => {
    grantSessionCategory(WS, SES, { level: "L2", categoryKey: "a" });
    expect(getSessionGrants(WS, "ses_other").size).toBe(0);
  });
});

describe("档位生命周期", () => {
  test("默认档；设置后生效；清空（模拟应用重启）回默认", () => {
    expect(getSessionPermissionMode(WS, SES)).toBe("default");
    setSessionPermissionMode(WS, SES, "full");
    expect(getSessionPermissionMode(WS, SES)).toBe("full");
    __resetPermissionPolicyForTest();
    expect(getSessionPermissionMode(WS, SES)).toBe("default");
  });

  test("档位状态带开启时间；重复设置同一档位不刷新时间", () => {
    setSessionPermissionMode(WS, SES, "full");
    const first = getSessionPermissionModeState(WS, SES);
    expect(first.mode).toBe("full");
    expect(typeof first.changedAt).toBe("number");
    setSessionPermissionMode(WS, SES, "full");
    expect(getSessionPermissionModeState(WS, SES).changedAt).toBe(first.changedAt);
    __resetPermissionPolicyForTest();
  });

  test("订阅在切档时触发", () => {
    let calls = 0;
    const unsubscribe = subscribePermissionPolicy(() => {
      calls += 1;
    });
    setSessionPermissionMode(WS, SES, "full");
    expect(calls).toBe(1);
    unsubscribe();
    __resetPermissionPolicyForTest();
  });

  test("清会话状态时档位与授权一起清掉", () => {
    setSessionPermissionMode(WS, SES, "full");
    grantSessionCategory(WS, SES, { level: "L3", categoryKey: "k" });
    clearSessionPermissionPolicy(WS, SES);
    expect(getSessionPermissionMode(WS, SES)).toBe("default");
    expect(getSessionGrants(WS, SES).size).toBe(0);
  });
});

describe("档位沿父子链继承", () => {
  const ROOT = "ses_policy_root";
  const CHILD = "ses_policy_child";
  const GRANDCHILD = "ses_policy_grandchild";

  test("子会话没有显式档位时沿用父会话的完全访问档", () => {
    registerSessionParent(WS, CHILD, ROOT);
    registerSessionParent(WS, GRANDCHILD, CHILD);
    setSessionPermissionMode(WS, ROOT, "full");

    expect(getSessionPermissionMode(WS, ROOT)).toBe("full");
    expect(getSessionPermissionMode(WS, CHILD)).toBe("full");
    expect(getSessionPermissionMode(WS, GRANDCHILD)).toBe("full");
    expect(getSessionPermissionModeState(WS, GRANDCHILD).mode).toBe("full");
  });

  test("子会话自己的显式档位优先于父会话", () => {
    registerSessionParent(WS, CHILD, ROOT);
    setSessionPermissionMode(WS, ROOT, "full");
    setSessionPermissionMode(WS, CHILD, "default");

    expect(getSessionPermissionMode(WS, CHILD)).toBe("default");
    // 孙会话取最近的显式档位（子会话的默认档），不再越过它继承根会话。
    registerSessionParent(WS, GRANDCHILD, CHILD);
    expect(getSessionPermissionMode(WS, GRANDCHILD)).toBe("default");
  });

  test("会话级授权不参与继承", () => {
    registerSessionParent(WS, CHILD, ROOT);
    grantSessionCategory(WS, ROOT, { level: "L2", categoryKey: "bash|L2|x" });
    grantSessionCategory(WS, CHILD, { level: "L2", categoryKey: "bash|L2|y" });

    expect([...getSessionGrants(WS, CHILD)]).toEqual(["bash|L2|y"]);
  });

  test("父链未登记时由请求侧回落到缓存键会话的档位", () => {
    setSessionPermissionMode(WS, ROOT, "full");
    // 子会话的父链没有登记：按请求自己的会话查不到，退到缓存键（根）的档位。
    expect(resolvePermissionModeForRequest(WS, CHILD, ROOT)).toBe("full");
    // 父链登记后结果一致。
    registerSessionParent(WS, CHILD, ROOT);
    expect(resolvePermissionModeForRequest(WS, CHILD, ROOT)).toBe("full");
  });
});
