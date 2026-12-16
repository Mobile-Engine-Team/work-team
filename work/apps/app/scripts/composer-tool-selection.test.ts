import { afterEach, describe, expect, it } from "bun:test";

import {
  getComposerHasLinkedTools,
  getComposerSelectedToolIds,
  useComposerStateStore,
} from "../src/react-app/domains/session/surface/composer-state-store";

const scopes = [
  "test-tool-selection-remount",
  "test-tool-selection-clear-content",
  "test-tool-selection-no-inherit-a",
  "test-tool-selection-no-inherit-b",
  "test-tool-selection-seeded-no-autoadd",
  "test-tool-selection-transfer-draft",
  "test-tool-selection-transfer-session",
  "test-tool-selection-transient-missing",
];

afterEach(() => {
  useComposerStateStore.setState({ sessions: {} });
});

describe("composer tool selection", () => {
  it("keeps manual selections when the tool picker mounts again", () => {
    const scope = scopes[0];
    const tools = ["A", "B", "C", "D", "E"].map((id) => ({ id, connected: true }));
    const { reconcileToolSelection, toggleToolSelection } = useComposerStateStore.getState();

    reconcileToolSelection(scope, tools);
    toggleToolSelection(scope, "A", true);
    toggleToolSelection(scope, "B", true);
    toggleToolSelection(scope, "C", true);

    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["A", "B", "C"]);

    reconcileToolSelection(scope, tools);

    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["A", "B", "C"]);
  });

  it("keeps tool selections when clearing sent composer content", () => {
    const scope = scopes[1];
    const { clearComposerContent, reconcileToolSelection, setDraft, toggleToolSelection } = useComposerStateStore.getState();

    reconcileToolSelection(scope, [{ id: "A", connected: true }]);
    toggleToolSelection(scope, "A", true);
    setDraft(scope, "send this");
    clearComposerContent(scope);

    expect(useComposerStateStore.getState().sessions[scope]?.draft).toBe("");
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["A"]);
  });

  it("seeds a new session with nothing selected, regardless of other sessions", () => {
    const sessionA = scopes[2];
    const sessionB = scopes[3];
    const tools = ["A", "B", "C", "D", "E"].map((id) => ({ id, connected: true }));
    const { reconcileToolSelection, toggleToolSelection } = useComposerStateStore.getState();

    // 会话 A:用户手动选择 [A, B]。
    reconcileToolSelection(sessionA, tools);
    toggleToolSelection(sessionA, "A", true);
    toggleToolSelection(sessionA, "B", true);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), sessionA)).toEqual(["A", "B"]);

    // 会话 B:首次进入默认全不选,不继承 A 的选择。
    reconcileToolSelection(sessionB, tools);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), sessionB)).toEqual([]);
  });

  it("does not auto-add newly connected tools after a session is seeded", () => {
    const scope = scopes[4];
    const { reconcileToolSelection, toggleToolSelection } = useComposerStateStore.getState();

    // 首次种子 → 默认全不选。
    reconcileToolSelection(scope, [{ id: "A", connected: true }]);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual([]);

    toggleToolSelection(scope, "A", true);

    // 之后新连接的 B 不应被自动纳入选择(仅剔除断开,不自动新增)。
    reconcileToolSelection(scope, [
      { id: "A", connected: true },
      { id: "B", connected: true },
    ]);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["A"]);
  });

  it("transfers the draft scope's selection to a newly created session", () => {
    const draft = scopes[5];
    const session = scopes[6];
    const tools = ["A", "B"].map((id) => ({ id, connected: true }));
    const { reconcileToolSelection, toggleToolSelection, transferToolSelection } = useComposerStateStore.getState();

    reconcileToolSelection(draft, tools);
    toggleToolSelection(draft, "A", true);
    transferToolSelection(draft, session);

    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), session)).toEqual(["A"]);

    // 转移后会话已种子,reconcile 不会重置其选择。
    reconcileToolSelection(session, tools);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), session)).toEqual(["A"]);
  });

  it("keeps a selected tool while the asynchronously loaded tool list is temporarily missing it", () => {
    const scope = scopes[7];
    const { reconcileToolSelection, toggleToolSelection } = useComposerStateStore.getState();

    reconcileToolSelection(scope, [{ id: "mail", connected: true }]);
    toggleToolSelection(scope, "mail", true);

    // 全局 MCP 注册表 hook 重挂载时会先渲染空快照，随后再补回自定义工具。
    reconcileToolSelection(scope, []);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["mail"]);

    reconcileToolSelection(scope, [{ id: "mail", connected: true }]);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual(["mail"]);

    reconcileToolSelection(scope, [{ id: "mail", connected: false }]);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual([]);
  });

  it("ties the toolbar green dot to connected-and-selected tools", () => {
    const scope = scopes[0];
    const { reconcileToolSelection, toggleToolSelection } = useComposerStateStore.getState();

    // 绿点语义 = 已连接且已开启；仅连接未开启不亮。
    reconcileToolSelection(scope, [
      { id: "A", connected: true },
      { id: "B", connected: false },
    ]);
    expect(getComposerHasLinkedTools(useComposerStateStore.getState(), scope)).toBe(false);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual([]);

    toggleToolSelection(scope, "A", true);
    expect(getComposerHasLinkedTools(useComposerStateStore.getState(), scope)).toBe(true);

    // 断开的工具被自动剔除，绿点熄灭。
    reconcileToolSelection(scope, [
      { id: "A", connected: false },
      { id: "B", connected: false },
    ]);
    expect(getComposerHasLinkedTools(useComposerStateStore.getState(), scope)).toBe(false);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual([]);

    // 已种子后不自动新增选择，绿点保持熄灭。
    reconcileToolSelection(scope, [{ id: "A", connected: true }]);
    expect(getComposerHasLinkedTools(useComposerStateStore.getState(), scope)).toBe(false);
    expect(getComposerSelectedToolIds(useComposerStateStore.getState(), scope)).toEqual([]);

    // 空快照视为异步重载中，保留上次绿点状态。
    reconcileToolSelection(scope, []);
    expect(getComposerHasLinkedTools(useComposerStateStore.getState(), scope)).toBe(false);
  });
});
