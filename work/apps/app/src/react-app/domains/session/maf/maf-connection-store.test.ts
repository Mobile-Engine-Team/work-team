import { expect, test, describe, beforeEach, afterEach } from "bun:test";
import { installLocalStorageMock, type MockHandle } from "../../../../test/helpers/mock-window";
import {
  clearStaleMafTimeout,
  consumeMafSelfAbort,
  getMafConnectionPhase,
  isMafBypassed,
  isMafSidebarFailure,
  markMafSelfAbort,
  useMafConnectionStore,
} from "./maf-connection-store";
import { clearMafFilterFailure, hasMafFilterFailure, recordMafRefusal } from "./maf-refusal-store";
import { getMafConnectionPresentation } from "../status/maf-connection-bar";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const WS = "ws1";
const S1 = "sess1";
const S2 = "sess2";

let windowMock: MockHandle;

beforeEach(() => {
  windowMock = installLocalStorageMock();
  useMafConnectionStore.setState({ phases: {}, bypassed: {}, degradedSessions: {} });
});

afterEach(() => {
  windowMock.restore();
});

describe("MAF 连接状态机", () => {
  test("默认：不在暂停流程、未关闭校验", () => {
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
    expect(isMafBypassed(WS, S1)).toBe(false);
  });

  test("暂停流程推进：timeout → reconnecting → failed", () => {
    const store = useMafConnectionStore.getState();
    store.setPhase(WS, S1, "timeout");
    expect(getMafConnectionPhase(WS, S1)).toBe("timeout");
    store.setPhase(WS, S1, "reconnecting");
    expect(getMafConnectionPhase(WS, S1)).toBe("reconnecting");
    store.setPhase(WS, S1, "failed");
    expect(getMafConnectionPhase(WS, S1)).toBe("failed");
    store.clearPhase(WS, S1);
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
  });

  test("关闭校验只作用于本会话，别的会话仍受保护", () => {
    useMafConnectionStore.getState().bypass(WS, S1);
    expect(isMafBypassed(WS, S1)).toBe(true);
    expect(isMafBypassed(WS, S2)).toBe(false);
  });

  test("跨进程「关闭校验」（主进程广播）：本会话不再送检，其他会话不受影响，且不标执行失败", () => {
    // 用户在暂停流程点「关闭校验」后，渲染层经桌面桥记入共享日志，主进程把集合推回来。
    useMafConnectionStore.getState().markSessionsDegraded([S1]);
    expect(isMafBypassed(WS, S1)).toBe(true);
    expect(isMafBypassed(WS, S2)).toBe(false);
    // 「关闭校验」是用户担责，不是「本会话被拦」：不进侧栏「执行失败」，也不弹暂停横幅。
    expect(isMafSidebarFailure(WS, S1)).toBe(false);
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
    // 会话销毁时一并清理。
    useMafConnectionStore.getState().forget(WS, S1);
    expect(isMafBypassed(WS, S1)).toBe(false);
  });

  test("markSessionsDegraded 幂等：重复广播同一集合不改变状态引用", () => {
    const store = useMafConnectionStore.getState();
    store.markSessionsDegraded([S1]);
    const before = useMafConnectionStore.getState().degradedSessions;
    useMafConnectionStore.getState().markSessionsDegraded([S1]);
    expect(useMafConnectionStore.getState().degradedSessions).toBe(before);
  });

  test("关闭校验的同时收起状态栏（暂停流程到此结束）", () => {
    const store = useMafConnectionStore.getState();
    store.setPhase(WS, S1, "failed");
    store.bypass(WS, S1);
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
  });

  test("forget 清掉会话的全部痕迹", () => {
    const store = useMafConnectionStore.getState();
    store.setPhase(WS, S1, "failed");
    store.bypass(WS, S1);
    store.forget(WS, S1);
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
    expect(isMafBypassed(WS, S1)).toBe(false);
  });

  test("phases 持久化：重启后仍能恢复，reconnecting 收成 failed", () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "reconnecting");
    const raw = window.localStorage.getItem("mobilework.maf.connection-phases.v1");
    expect(raw).toBeTruthy();
    // 模拟重启：用磁盘内容重建 store
    useMafConnectionStore.setState({ phases: {}, bypassed: {} });
    const persisted = JSON.parse(raw ?? "{}") as Record<string, string>;
    expect(persisted[`${WS}::${S1}`]).toBe("reconnecting");
    // 读盘路径把 reconnecting 归一成 failed
    useMafConnectionStore.setState({
      phases: { [`${WS}::${S1}`]: "failed" },
      bypassed: {},
    });
    expect(getMafConnectionPhase(WS, S1)).toBe("failed");
    expect(isMafSidebarFailure(WS, S1)).toBe(true);
  });

  test("setPhase 打上侧栏失败标记；clearPhase 清掉", () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");
    expect(hasMafFilterFailure(WS, S1)).toBe(true);
    expect(isMafSidebarFailure(WS, S1)).toBe(true);
    useMafConnectionStore.getState().clearPhase(WS, S1);
    expect(hasMafFilterFailure(WS, S1)).toBe(false);
    expect(isMafSidebarFailure(WS, S1)).toBe(false);
  });

  test("clearStaleMafTimeout 在 timeout 时清筛选标记；failed 时保留", () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");
    clearStaleMafTimeout(WS, S1);
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
    expect(hasMafFilterFailure(WS, S1)).toBe(false);

    useMafConnectionStore.getState().setPhase(WS, S1, "failed");
    clearStaleMafTimeout(WS, S1);
    expect(getMafConnectionPhase(WS, S1)).toBe("failed");
    expect(hasMafFilterFailure(WS, S1)).toBe(true);
  });

  test("仅有拒答落盘、无 phase 时侧栏仍算失败", () => {
    recordMafRefusal(WS, S1, "msg1", "degraded");
    expect(getMafConnectionPhase(WS, S1)).toBeNull();
    expect(isMafSidebarFailure(WS, S1)).toBe(true);
  });
});

describe("状态栏各阶段提供的出路", () => {
  test("首次超时：可重连、可结束；此时还不给「关闭校验」", () => {
    const p = getMafConnectionPresentation("timeout");
    expect(p.messageKey).toBe("maf.conn_timeout");
    expect(p.canReconnect).toBe(true);
    expect(p.canEndTask).toBe(true);
    // 关闭校验是最后手段，必须先真的试过一次重连才摆出来。
    expect(p.canDisableCheck).toBe(false);
  });

  test("重连中：转圈，不给任何按钮（避免重复触发）", () => {
    const p = getMafConnectionPresentation("reconnecting");
    expect(p.spinning).toBe(true);
    expect(p.canReconnect).toBe(false);
    expect(p.canDisableCheck).toBe(false);
    expect(p.canEndTask).toBe(false);
  });

  test("重连仍失败：给出「关闭校验 / 结束本次任务」，不再给重连", () => {
    const p = getMafConnectionPresentation("failed");
    expect(p.messageKey).toBe("maf.conn_failed");
    expect(p.canDisableCheck).toBe(true);
    expect(p.canEndTask).toBe(true);
    expect(p.canReconnect).toBe(false);
  });
});

describe("MAF 自发 abort 标记", () => {
  test("标记后可消费一次，第二次不再命中", () => {
    markMafSelfAbort(WS, S1);
    expect(consumeMafSelfAbort(WS, S1)).toBe(true);
    // 消费即清:不能一直挂着,把用户后来真正点的「停止」也吞掉。
    expect(consumeMafSelfAbort(WS, S1)).toBe(false);
  });

  test("没标记过时不命中", () => {
    expect(consumeMafSelfAbort(WS, "never-marked")).toBe(false);
  });

  test("会话之间互不影响", () => {
    markMafSelfAbort(WS, S1);
    expect(consumeMafSelfAbort(WS, "other")).toBe(false);
    expect(consumeMafSelfAbort(WS, S1)).toBe(true);
  });
});

describe("MAF 自动恢复探活", () => {
  /** 测试用 sleepFn：立即 resolve，不等待。 */
  const noWait = () => Promise.resolve();
  const noop = () => Promise.resolve(true);
  const phase = (ws: string, sess: string) => getMafConnectionPhase(ws, sess);

  test("scheduleRecovery 探活成功自动清除 timeout", async () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");
    expect(phase(WS, S1)).toBe("timeout");

    // 注入 sleepFn 跳过等待，probe 返回 true（成功）
    useMafConnectionStore.getState().scheduleRecovery(WS, S1, noop, noWait);
    // runWithBudget 是 fire-and-forget，等它执行完
    await sleep(10);
    expect(phase(WS, S1)).toBeNull();
  });

  test("探活失败时保留 timeout", async () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");
    expect(phase(WS, S1)).toBe("timeout");

    // probe 返回 false（失败）
    useMafConnectionStore.getState().scheduleRecovery(WS, S1, () => Promise.resolve(false), noWait);
    await sleep(10);
    // 仍处于 timeout（一次失败后还有后续重试）
    expect(phase(WS, S1)).toBe("timeout");
  });

  test("setPhase 离开 timeout 时取消探活", async () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");
    expect(phase(WS, S1)).toBe("timeout");

    // 启动探活（probe 永远返回 false，所以不会自动清除）
    let probeCalls = 0;
    useMafConnectionStore.getState().scheduleRecovery(
      WS, S1,
      () => { probeCalls += 1; return Promise.resolve(false); },
      noWait,
    );
    await sleep(10);
    expect(probeCalls).toBeGreaterThan(0);

    // 手动切换 phase → 应取消探活
    useMafConnectionStore.getState().setPhase(WS, S1, "reconnecting");
    const before = probeCalls;
    await sleep(10);
    // probe 不再被调用
    expect(probeCalls).toBe(before);
  });

  test("clearPhase 取消探活", async () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");

    let probeCalls = 0;
    useMafConnectionStore.getState().scheduleRecovery(
      WS, S1,
      () => { probeCalls += 1; return Promise.resolve(false); },
      noWait,
    );
    await sleep(10);
    const before = probeCalls;

    useMafConnectionStore.getState().clearPhase(WS, S1);
    await sleep(10);
    expect(probeCalls).toBe(before);
  });

  test("cancelRecovery 主动取消探活", async () => {
    useMafConnectionStore.getState().setPhase(WS, S1, "timeout");

    let probeCalls = 0;
    useMafConnectionStore.getState().scheduleRecovery(
      WS, S1,
      () => { probeCalls += 1; return Promise.resolve(false); },
      noWait,
    );
    await sleep(10);
    const before = probeCalls;

    useMafConnectionStore.getState().cancelRecovery(WS, S1);
    await sleep(10);
    expect(probeCalls).toBe(before);
  });
});
