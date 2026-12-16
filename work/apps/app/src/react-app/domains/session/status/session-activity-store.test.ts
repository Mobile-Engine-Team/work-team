import { expect, test, describe, beforeEach } from "bun:test";
import { deriveBusySessionCount, isBusySessionActivityStatus, resolveAssistantActivityIndicatorStatus, useSessionActivityStore } from "./session-activity-store";

const WS = "ws_1";
const WS2 = "ws_2";
const S1 = "ses_1";
const S2 = "ses_2";
const S3 = "ses_3";

const busy = { type: "busy" } as const;

beforeEach(() => {
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
});

const status = (workspaceId: string, sessionId: string) =>
  useSessionActivityStore.getState().getStatus(workspaceId, sessionId);

describe("reconcileWorkspaceBusy —— 以引擎为准清除陈旧忙碌态", () => {
  test("引擎空闲(空集合)时,thinking / waiting / compacting 全部置回 idle", () => {
    const store = useSessionActivityStore.getState();
    store.setRunStatus(WS, S1, busy); // thinking
    store.setWaitingRequest(WS, S2, "permission", "perm_1", true); // waiting
    store.setRunStatus(WS, S3, busy); // 压缩只发生在活跃 run 上（见 markSessionRunCompacting）
    store.beginCompaction(WS, S3, "auto"); // compacting
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("waiting");
    expect(status(WS, S3)).toBe("compacting");

    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set());

    expect(status(WS, S1)).toBe("idle");
    expect(status(WS, S2)).toBe("idle");
    expect(status(WS, S3)).toBe("idle");
  });

  test("带 generation 的本地 run 不被引擎空集对账提前清掉", () => {
    const store = useSessionActivityStore.getState();
    store.beginRun(WS, S1, "automation:ses_1");
    store.markRunSubmitted(WS, S1, "automation:ses_1");
    expect(status(WS, S1)).toBe("thinking");

    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set());

    expect(status(WS, S1)).toBe("thinking");
  });

  test("引擎确认在忙的会话保留,其余陈旧忙碌态置回 idle", () => {
    const store = useSessionActivityStore.getState();
    store.setRunStatus(WS, S1, busy); // 引擎确认在跑 —— 应保留
    store.setRunStatus(WS, S2, busy); // 陈旧残留 —— 应清除
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("thinking");

    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set([S1]));

    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("idle");
  });

  test("待处理权限的会话在引擎忙集合里时不被误清", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    expect(status(WS, S1)).toBe("waiting");

    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set([S1]));

    expect(status(WS, S1)).toBe("waiting");
  });

  test("不影响 idle 会话,也不影响其它工作区", () => {
    const store = useSessionActivityStore.getState();
    store.setRunStatus(WS, S1, { type: "idle" }); // 已 idle
    store.setRunStatus(WS2, S2, busy); // 另一个工作区,在忙
    expect(status(WS, S1)).toBe("idle");
    expect(status(WS2, S2)).toBe("thinking");

    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set());

    expect(status(WS, S1)).toBe("idle");
    expect(status(WS2, S2)).toBe("thinking"); // 只作用于传入的工作区
  });

  test("空白工作区 id / 无忙碌会话时为无副作用 no-op", () => {
    const store = useSessionActivityStore.getState();
    store.setRunStatus(WS, S1, busy);
    const before = useSessionActivityStore.getState().statusesByWorkspaceId;

    useSessionActivityStore.getState().reconcileWorkspaceBusy("  ", new Set());
    // 无匹配工作区,引用不变
    expect(useSessionActivityStore.getState().statusesByWorkspaceId).toBe(before);

    // 该会话确在忙,传入不含它的集合会清掉;这里验证「引擎仍认为它忙」则保留
    useSessionActivityStore.getState().reconcileWorkspaceBusy(WS, new Set([S1]));
    expect(status(WS, S1)).toBe("thinking");
  });
});

describe("beginWorkspaceReload —— reload 落地后结算本地忙碌", () => {
  test("带 generation 的本地 run 也结算为 idle（不跳过本地 run 拦截）", () => {
    const store = useSessionActivityStore.getState();
    store.beginRun(WS, S1, "run:stale");
    store.markRunSubmitted(WS, S1, "run:stale");
    expect(status(WS, S1)).toBe("thinking");

    useSessionActivityStore.getState().beginWorkspaceReload(WS)();

    expect(status(WS, S1)).toBe("idle");
    expect(useSessionActivityStore.getState().getRun(WS, S1).phase).toBe("idle");
  });

  test("等待确认与压缩一并清回 idle", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    store.setWaitingRequest(WS, S2, "question", "q_1", true);
    store.setRunStatus(WS, S3, busy);
    store.beginCompaction(WS, S3, "auto");

    useSessionActivityStore.getState().beginWorkspaceReload(WS)();

    expect(status(WS, S1)).toBe("idle");
    expect(status(WS, S2)).toBe("idle");
    expect(status(WS, S3)).toBe("idle");
  });

  test("error 态保留，其它工作区不受影响", () => {
    const store = useSessionActivityStore.getState();
    store.setRunStatus(WS, S1, busy);
    store.setError(WS, S1, "boom");
    store.setRunStatus(WS2, S2, busy);

    useSessionActivityStore.getState().beginWorkspaceReload(WS)();

    expect(status(WS, S1)).toBe("error");
    expect(status(WS2, S2)).toBe("thinking");
  });

  test("空白工作区 / 无忙碌会话为无副作用 no-op", () => {
    const before = useSessionActivityStore.getState().statusesByWorkspaceId;
    useSessionActivityStore.getState().beginWorkspaceReload("  ")();
    expect(useSessionActivityStore.getState().statusesByWorkspaceId).toBe(before);

    useSessionActivityStore.getState().setRunStatus(WS, S1, { type: "idle" });
    const after = useSessionActivityStore.getState().statusesByWorkspaceId;
    useSessionActivityStore.getState().beginWorkspaceReload(WS)();
    expect(useSessionActivityStore.getState().statusesByWorkspaceId).toBe(after);
  });
});

describe("applyPolledActivity —— 非选中工作区轮询兜底", () => {
  test("busy → 执行中(thinking),waiting → 待确认(waiting)", () => {
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set([S1]), new Set([S2]));
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("waiting");
  });

  test("同时在 busy 与 waiting 集合时,待确认优先", () => {
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set([S1]), new Set([S1]));
    expect(status(WS, S1)).toBe("waiting");
  });

  test("引擎快照里不再出现的会话,本地忙碌态清回 idle", () => {
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set([S1, S2]), new Set());
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("thinking");

    // 下一轮只剩 S1 在忙 —— S2 应回 idle
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set([S1]), new Set());
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS, S2)).toBe("idle");
  });

  test("不清除 SSE 设置的 error 态(跨工作区切换时保留报错)", () => {
    useSessionActivityStore.getState().setError(WS, S1, "boom");
    expect(status(WS, S1)).toBe("error");

    // 引擎快照为空(该会话已不在忙),error 不应被兜底轮询清掉
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set(), new Set());
    expect(status(WS, S1)).toBe("error");
  });

  test("只作用于传入的工作区", () => {
    useSessionActivityStore.getState().setRunStatus(WS2, S3, busy);
    useSessionActivityStore.getState().applyPolledActivity(WS, new Set([S1]), new Set());
    expect(status(WS, S1)).toBe("thinking");
    expect(status(WS2, S3)).toBe("thinking");
  });
});

describe("waiting 展示态 —— pending HITL 缓存镜像（Slice 5.5）", () => {
  test("permission.asked → session.idle：waiting 不闪回 idle（修复前会闪烁）", () => {
    const store = useSessionActivityStore.getState();
    // 引擎 permission.asked：缓存与 store 镜像同时立起等待态
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    expect(status(WS, S1)).toBe("waiting");

    // 工具调用停在服务端 Deferred 上，引擎紧跟着报 session.idle —— 这是合法暂停，
    // pending 缓存（hasUnansweredHitl 的同一份事实）仍在，展示态不得回落。
    useSessionActivityStore.getState().setRunStatus(WS, S1, { type: "idle" });
    expect(status(WS, S1)).toBe("waiting");

    // permission.replied：缓存清空单条条目，镜像同步撤下 → 正确退出 waiting
    useSessionActivityStore.getState().setWaitingRequest(WS, S1, "permission", "perm_1", false);
    expect(status(WS, S1)).toBe("idle");
  });

  test("question.asked → session.idle 同样不闪烁", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "question", "q_1", true);
    expect(status(WS, S1)).toBe("waiting");

    useSessionActivityStore.getState().setRunStatus(WS, S1, { type: "idle" });
    expect(status(WS, S1)).toBe("waiting");

    useSessionActivityStore.getState().setWaitingRequest(WS, S1, "question", "q_1", false);
    expect(status(WS, S1)).toBe("idle");
  });

  test("本地 run 进行中的 asked→idle：保持 waiting，应答后回到 run 相位而非 idle", () => {
    const store = useSessionActivityStore.getState();
    store.beginRun(WS, S1, "user-1");
    store.markRunSubmitted(WS, S1, "user-1");
    store.setRunStatus(WS, S1, busy);
    expect(status(WS, S1)).toBe("thinking");

    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    expect(status(WS, S1)).toBe("waiting");

    // 修复前：idle 清掉 waiting 字段，状态闪回 thinking；修复后保持 waiting。
    useSessionActivityStore.getState().setRunStatus(WS, S1, { type: "idle" });
    expect(status(WS, S1)).toBe("waiting");

    // 应答后等待态撤下，run 相位（engineIdle、无输出）接管 → thinking。
    useSessionActivityStore.getState().setWaitingRequest(WS, S1, "permission", "perm_1", false);
    expect(status(WS, S1)).toBe("thinking");
  });

  test("快照 idle 同样不清等待态；快照重播种（replaceWaitingRequests）镜像退出", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    expect(status(WS, S1)).toBe("waiting");

    // 重连对账的快照也走 applyRunStatusToRecord：idle 快照不得抹掉等待态。
    useSessionActivityStore.getState().seedSessionRun(WS, S1, { type: "idle" }, false);
    expect(status(WS, S1)).toBe("waiting");

    // refreshPendingHitlRequests 拿到权威快照后重播种：pending 为空 → 退出 waiting。
    useSessionActivityStore.getState().replaceWaitingRequests(WS, S1, "permission", []);
    expect(status(WS, S1)).toBe("idle");
  });

  test("run 生命周期终结仍清理等待态（beginRun / completeRun 语义不变）", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    store.beginRun(WS, S1, "user-1");
    expect(status(WS, S1)).not.toBe("waiting");

    useSessionActivityStore.getState().setWaitingRequest(WS, S2, "question", "q_1", true);
    useSessionActivityStore.getState().completeRun(WS, S2);
    expect(status(WS, S2)).toBe("idle");
  });
});

describe("resolveAssistantActivityIndicatorStatus —— 转录末尾活动指示档位", () => {
  test("thinking / responding / waiting 展示分档指示", () => {
    expect(resolveAssistantActivityIndicatorStatus("thinking")).toBe("thinking");
    expect(resolveAssistantActivityIndicatorStatus("responding")).toBe("responding");
    expect(resolveAssistantActivityIndicatorStatus("waiting")).toBe("waiting");
  });

  test("compacting / error / idle 不展示活动指示", () => {
    expect(resolveAssistantActivityIndicatorStatus("compacting")).toBeNull();
    expect(resolveAssistantActivityIndicatorStatus("error")).toBeNull();
    expect(resolveAssistantActivityIndicatorStatus("idle")).toBeNull();
  });
});

describe("isBusySessionActivityStatus —— reload 门禁 busy 判据(SSOT)", () => {
  test("thinking / responding / waiting / compacting 占用引擎,reload 会打断", () => {
    for (const busyStatus of ["thinking", "responding", "waiting", "compacting"] as const) {
      expect(isBusySessionActivityStatus(busyStatus)).toBe(true);
    }
  });

  test("idle / error 不算忙,不阻断 reload", () => {
    expect(isBusySessionActivityStatus("idle")).toBe(false);
    expect(isBusySessionActivityStatus("error")).toBe(false);
  });
});

describe("deriveBusySessionCount —— quit 确认活跃计数（P1-5）", () => {
  test("空表 / 全 idle → 0；单工作区多忙 / 跨工作区累加", () => {
    const store = useSessionActivityStore.getState();
    expect(deriveBusySessionCount({})).toBe(0);

    store.setRunStatus(WS, S1, busy);
    store.setRunStatus(WS, S2, busy);
    store.setRunStatus(WS2, S3, busy);
    expect(deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId)).toBe(3);

    useSessionActivityStore.getState().setRunStatus(WS, S1, { type: "idle" });
    expect(deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId)).toBe(2);

    useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
    expect(deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId)).toBe(0);
  });

  test("与 isBusySessionActivityStatus 同口径：waiting/compacting 计入，error 不计", () => {
    useSessionActivityStore.setState({
      recordsByWorkspaceId: {},
      statusesByWorkspaceId: {
        [WS]: { [S1]: "waiting", [S2]: "compacting", [S3]: "error" },
      },
    });
    expect(deriveBusySessionCount(useSessionActivityStore.getState().statusesByWorkspaceId)).toBe(2);
  });
});


describe("clearWaitingRequest —— HITL 应答收口的成对镜像清理", () => {
  test("按 requestId 清掉镜像,waiting 状态随最后一条例消失", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    store.setWaitingRequest(WS, S1, "permission", "perm_2", true);
    expect(status(WS, S1)).toBe("waiting");

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "perm_1");
    expect(status(WS, S1)).toBe("waiting"); // perm_2 还在

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "perm_2");
    expect(status(WS, S1)).toBe("idle");
  });

  test("镜像漂移到多个会话键下(注册前后各一条)时一并清除", () => {
    const store = useSessionActivityStore.getState();
    // asked 先于父子登记到达(写子会话键)与 replied 按根键清理错位的历史场景:
    // 同一 requestId 可能同时挂在两个键下,收口必须都能清掉。
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    store.setWaitingRequest(WS, S2, "permission", "perm_1", true);
    expect(status(WS, S1)).toBe("waiting");
    expect(status(WS, S2)).toBe("waiting");

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "perm_1");
    expect(status(WS, S1)).toBe("idle");
    expect(status(WS, S2)).toBe("idle");
  });

  test("只清指定 kind:question 镜像不受 permission 清理影响", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "req_1", true);
    store.setWaitingRequest(WS, S1, "question", "req_1", true);

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "req_1");

    const record = useSessionActivityStore.getState().recordsByWorkspaceId[WS]?.[S1];
    expect(record?.waitingPermissionIds).toEqual([]);
    expect(record?.waitingQuestionIds).toEqual(["req_1"]);
    expect(status(WS, S1)).toBe("waiting");
  });

  test("不影响其它工作区;未知 id / 空白入参为无副作用 no-op", () => {
    const store = useSessionActivityStore.getState();
    store.setWaitingRequest(WS, S1, "permission", "perm_1", true);
    store.setWaitingRequest(WS2, S1, "permission", "perm_1", true);
    const before = useSessionActivityStore.getState().statusesByWorkspaceId;

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "perm_unknown");
    expect(useSessionActivityStore.getState().statusesByWorkspaceId).toBe(before);

    useSessionActivityStore.getState().clearWaitingRequest("  ", "permission", "perm_1");
    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "  ");
    expect(status(WS, S1)).toBe("waiting");

    useSessionActivityStore.getState().clearWaitingRequest(WS, "permission", "perm_1");
    expect(status(WS, S1)).toBe("idle");
    expect(status(WS2, S1)).toBe("waiting"); // 只作用于传入的工作区
  });
});

describe("retryNetworkGate —— 无网本地结算，不把思考中挂起", () => {
  const retry = { type: "retry", attempt: 3, message: "retry", next: Date.now() + 1000 } as const;

  test("置 gate 后立刻离开 thinking，后续 retry 不得复活", () => {
    const store = useSessionActivityStore.getState();
    store.beginRun(WS, S1, "user-1");
    store.setRunStatus(WS, S1, busy);
    expect(status(WS, S1)).toBe("thinking");

    store.setRetryNetworkGate(WS, S1, { target: "http://office.test", checkedAt: 1 });
    expect(status(WS, S1)).toBe("error");
    expect(store.getRetryNetworkGate(WS, S1)?.target).toBe("http://office.test");

    store.setRunStatus(WS, S1, retry);
    expect(status(WS, S1)).toBe("error");
    expect(store.getRetryNetworkGate(WS, S1)?.target).toBe("http://office.test");
  });

  test("beginRun 清掉 gate，新一轮可以重新进入 thinking", () => {
    const store = useSessionActivityStore.getState();
    store.setRetryNetworkGate(WS, S1, { target: null, checkedAt: 1 });
    expect(status(WS, S1)).toBe("error");

    store.beginRun(WS, S1, "user-2");
    expect(store.getRetryNetworkGate(WS, S1)).toBeNull();
    expect(status(WS, S1)).toBe("thinking");
  });
});
