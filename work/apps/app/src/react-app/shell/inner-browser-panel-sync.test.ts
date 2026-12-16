import { expect, test } from "bun:test";
import { installWindowMock } from "../../test/helpers/mock-window";
import { OPEN_WORKBENCH_EVENT, useWorkbenchStore } from "../domains/session/panel/workbench-store";
import { closeInnerBrowserPanel, showInnerBrowserPanel } from "./inner-browser-panel-sync";
import { useUiStateStore } from "./ui-state-store";

test("a delayed background open updates only its owner and is available when returning to that task", async () => {
  const uiBefore = useUiStateStore.getState();
  const workbenchBefore = useWorkbenchStore.getState();
  const events: Event[] = [];
  const windowMock = installWindowMock({ dispatchEvent: (event: Event) => { events.push(event); return true; } });
  try {
    useUiStateStore.setState({ sidePanelState: { ses_a: "workbench", ses_b: null } });
    useWorkbenchStore.getState().setMode("ses_a", "files");
    const foregroundState = useWorkbenchStore.getState().sessions.ses_a;
    // The open began on B; before it completes the user returns to A.
    await Promise.resolve();
    showInnerBrowserPanel("ses_b");
    expect(useUiStateStore.getState().sidePanelState).toEqual({ ses_a: "workbench", ses_b: "workbench" });
    expect(useWorkbenchStore.getState().sessions.ses_a).toBe(foregroundState);
    expect(useWorkbenchStore.getState().sessions.ses_b.mode).toBe("inner-browser");
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe(OPEN_WORKBENCH_EVENT);
    expect(Reflect.get(events[0], "detail")).toEqual({ sessionId: "ses_b", keepWidth: true });
    closeInnerBrowserPanel("ses_b");
    expect(useUiStateStore.getState().sidePanelState).toEqual({ ses_a: "workbench", ses_b: null });
    expect(useWorkbenchStore.getState().sessions.ses_b.mode).toBe("files");
    expect(useWorkbenchStore.getState().sessions.ses_a).toBe(foregroundState);
    // A late browser-close notification must preserve a file/tool preview.
    closeInnerBrowserPanel("ses_a");
    expect(useUiStateStore.getState().sidePanelState.ses_a).toBe("workbench");
  } finally {
    useUiStateStore.setState(uiBefore, true);
    useWorkbenchStore.setState(workbenchBefore, true);
    windowMock.restore();
  }
});
