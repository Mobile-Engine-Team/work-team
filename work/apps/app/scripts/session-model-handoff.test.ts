import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sessionRoute = readFileSync(
  join(import.meta.dir, "../src/react-app/shell/session-route.tsx"),
  "utf8",
);
// 首发编排已下沉(Slice 3 PR 3.1):createFirstSendSession / submitFirstSend /
// runFirstSendRequest 的钉位锚点改读控制器模块;enterCreatedFirstSendTask 等
// overlay 表现层辅助仍留在 session-route。
const sessionSendController = readFileSync(
  join(import.meta.dir, "../src/react-app/domains/session/chat/session-send-controller.ts"),
  "utf8",
);
const sessionSurface = readFileSync(
  join(import.meta.dir, "../src/react-app/domains/session/surface/session-surface.tsx"),
  "utf8",
);

function blockIn(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThan(-1);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

function block(start: string, end: string): string {
  return blockIn(sessionRoute, start, end);
}

function expectOrdered(source: string, markers: string[]): void {
  let previous = -1;
  for (const marker of markers) {
    const current = source.indexOf(marker, previous + 1);
    expect(current).toBeGreaterThan(previous);
    previous = current;
  }
}

describe("session model handoff", () => {
  it("captures precreated session models before navigation", () => {
    const directCreate = block(
      "const handleCreateTaskInWorkspace = useCallback(",
      "const handleCreateTaskWithPrompt = useCallback(",
    );
    expectOrdered(directCreate, [
      "workspaceClient.session.create(",
      "setSessionModel(",
      "navigateToWorkspaceSession(",
    ]);

    const promptedCreate = block(
      "const handleCreateTaskWithPrompt = useCallback(",
      "// Keep the surfaceProps ref pointed at the latest handler",
    );
    expectOrdered(promptedCreate, [
      "setDraft(NEW_TASK_DRAFT_SCOPE, prompt)",
      "handleStartNewTaskDraft(workspaceId)",
    ]);
  });

  it("captures first-send models for creation, retry, and navigation", () => {
    const create = blockIn(
      sessionSendController,
      "const createFirstSendSession = async (",
      "const submitFirstSend = async (",
    );
    expectOrdered(create, ["session.create(", "setSessionModel(", "return session"]);

    const submit = blockIn(
      sessionSendController,
      "const submitFirstSend = async (",
      "const registerFirstSendSession = (",
    );
    expectOrdered(submit, ["setSessionModel(", "await qualifyIdentityResult(dispatchPrompt("]);

    const request = blockIn(
      sessionSendController,
      "const runFirstSendRequest = async (",
      "const sendNewTaskDraft = async (",
    );
    expectOrdered(request, [
      "firstSendSessionRegistryRef.current.consume",
      "setSessionModel(target.id, latestSession.id, resolvedModel)",
      "registerFirstSendSession(target, latestSession)",
      "navigateToWorkspaceSession(target.id, latestSession.id)",
    ]);

    const recover = block(
      "const enterCreatedFirstSendTask = useCallback(",
      "const retryFirstSend = useCallback(",
    );
    expectOrdered(recover, ["setSessionModel(", "registerFirstSendSession(", "navigateToWorkspaceSession("]);
  });

  it("inherits a fork model before opening the fork", () => {
    const fork = block("onForkAtMessage:", "onChangeModel:");
    expectOrdered(fork, ["forkSession(", "setSessionModel(", "navigateToWorkspaceSession("]);
  });

  it("applies server session.model snapshots before paint", () => {
    expect(sessionSurface).toContain("useLayoutEffect(() => {");
    const syncStart = sessionSurface.indexOf("useLayoutEffect(() => {");
    const syncEnd = sessionSurface.indexOf("const desktopOfflineRecoveryVisible", syncStart);
    const sync = sessionSurface.slice(syncStart, syncEnd);
    expectOrdered(sync, ["if (!sessionModelRef) return", "props.onSessionModelSnapshot(sessionModelRef)"]);
    expect(sync).toContain("[props.onSessionModelSnapshot, props.sessionId, sessionModelRef]");
    expect(sync).not.toContain("props.onModelChange(sessionModelRef)");
  });

  it("persists draft navigation and keeps full-screen picker intents scoped", () => {
    expect(sessionRoute).toContain(
      "useRef<string | null>(readNewTaskDraftWorkspaceId())",
    );
    const startDraft = block(
      "const handleStartNewTaskDraft = useCallback(",
      "const handleSelectWorkspaceForNewTaskDraft = useCallback(",
    );
    expectOrdered(startDraft, ["setNewTaskDraftWorkspace(", "navigateToWorkspaceSession("]);

    expect(sessionRoute).toContain(
      'useState<"default" | "session">("default")',
    );

    const sessionSurfaceProps = block(
      "const surfaceProps = useMemo(() =>",
      "const handleOpenCreateWorkspace",
    );
    expectOrdered(sessionSurfaceProps, [
      'setModelPickerIntent("session")',
      "setModelPickerOpen(true)",
    ]);

    const controlPicker = block(
      "const openModelPickerForControl = useCallback(",
      "useSessionControlActions",
    );
    expectOrdered(controlPicker, [
      'setModelPickerIntent("default")',
      "setModelPickerOpen(true)",
    ]);

    const modal = block("<ModelPickerModal", "</WorkspaceProvider>");
    expect(modal).toContain("target={modelPickerIntent}");
    expect(modal).toContain('modelPickerIntent === "session" ? selectedSessionModel : selectedWorkspaceModel');
    expect(modal).toContain('if (modelPickerIntent === "session") setSelectedSessionModel(next)');
    expect(modal).toContain("else setSelectedWorkspaceModel(next)");
    expect(sessionRoute).toContain("filterAutoModelOptions(modelOptions, allowAutoModel)");
  });
});
