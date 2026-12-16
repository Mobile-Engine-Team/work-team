import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAutomationWorkspace, type AutomationWorkspaceRequest } from "./automation-workspace.js";
import { SessionSubdirStore } from "./session-subdir-map.js";
import { buildWorkspaceInfos, workspaceIdForPath } from "./workspaces.js";
import type { WorkspaceInfo } from "./types.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mw-automation-layout-"));
  roots.push(root);
  const defaultPath = join(root, "MobileWork");
  const workspaces: WorkspaceInfo[] = [
    { id: "default", path: defaultPath, name: "默认", isDefault: true, preset: "starter", workspaceType: "local" },
    { id: "user", path: join(root, "user"), name: "用户目录", preset: "starter", workspaceType: "local" },
  ];
  const request: AutomationWorkspaceRequest = {
    accountId: "account-a", jobId: "job-a", name: "每日任务", createdAt: new Date(2026, 8, 5, 12, 30, 0).getTime(),
  };
  const allocate = (input = request) => resolveAutomationWorkspace(input, workspaces, async (entry) => {
    const workspace: WorkspaceInfo = { ...entry, id: workspaceIdForPath(entry.path), preset: "starter", workspaceType: "local" };
    workspaces.push(workspace);
    return workspace;
  });
  return { root, defaultPath, workspaces, request, allocate };
}

test("auto/default jobs get separate timestamp workspaces, runs remain beneath them and parent lists exclude them", async () => {
  const { defaultPath, request, allocate } = fixture();
  const auto = await allocate();
  const selectedDefault = await allocate({ ...request, jobId: "job-b", workspaceId: "default" });
  expect(auto.workspace.path).toBe(join(defaultPath, "automation-2026-09-05-12-30-00"));
  expect(selectedDefault.workspace.path).toBe(`${auto.workspace.path}-2`);
  expect(auto.autoWorkspaceId).toBe(auto.workspace.id);
  const sessions = new SessionSubdirStore(auto.workspace.path);
  const first = sessions.allocateTimestampDir();
  const second = sessions.allocateTimestampDir();
  expect(first).not.toBe(second);
  expect(new SessionSubdirStore(defaultPath).listDirs()).toEqual([]);
  expect((await allocate()).workspace.id).toBe(auto.workspace.id);
  const otherAccount = await allocate({ ...request, accountId: "account-b" });
  expect(otherAccount.workspace.path).toBe(`${auto.workspace.path}-3`);
});

test("root switch and registry reload preserve existing workspaces; new jobs follow the current default", async () => {
  const { root, workspaces, request, allocate } = fixture();
  const original = await allocate({ ...request, workspaceId: "default" });
  workspaces[0].isDefault = false;
  workspaces.push({ ...workspaces[0], id: "new-default", isDefault: true, path: join(root, "changed") });
  const restored = buildWorkspaceInfos(JSON.parse(JSON.stringify(workspaces)), root);
  const recover = await resolveAutomationWorkspace({ ...request, workspaceId: "default" }, restored, async () => { throw new Error("must reuse"); });
  expect(recover.workspace.path).toBe(original.workspace.path);
  const pinned = await allocate({ ...request, workspaceId: "default", executionWorkspaceId: original.workspace.id });
  expect(pinned.workspace.path).toBe(original.workspace.path);
  const next = await allocate({ ...request, jobId: "new-job" });
  expect(next.workspace.path).toBe(join(root, "changed", "automation-2026-09-05-12-30-00"));
});

test("ordinary workspaces remain in place even after default status changes", async () => {
  const { workspaces, request, allocate } = fixture();
  const ordinary = await allocate({ ...request, workspaceId: "user" });
  expect(ordinary.workspace).toBe(workspaces[1]);
  expect(ordinary.autoWorkspaceId).toBeUndefined();
  workspaces[1].isDefault = true;
  expect((await allocate({ ...request, workspaceId: "user", executionWorkspaceId: "user" })).workspace.id).toBe("user");
  await expect(allocate({ ...request, executionWorkspaceId: "deleted" })).rejects.toMatchObject({ status: 404 });
});

test("without a registered default, authoritative prod/UAT/settings paths are honored", async () => {
  const { root, workspaces, request, allocate } = fixture();
  workspaces.splice(0, 1);
  for (const directory of ["MobileWork", "MobileWork-UAT", "用户设置目录"]) {
    const rootPath = join(root, directory);
    const result = await allocate({ ...request, jobId: directory, rootPath });
    expect(result.workspace.path).toBe(join(rootPath, "automation-2026-09-05-12-30-00"));
  }
});

test("selection intent survives a default switch before the first run", async () => {
  const { root, request, workspaces, allocate } = fixture();
  workspaces[0].isDefault = false;
  workspaces[1].isDefault = true;
  const pendingDefault = await allocate({ ...request, workspaceId: "default", useDefaultWorkspace: true });
  expect(pendingDefault.workspace.path).toBe(join(root, "user", "automation-2026-09-05-12-30-00"));
  const pendingOrdinary = await allocate({ ...request, jobId: "ordinary", workspaceId: "user", useDefaultWorkspace: false });
  expect(pendingOrdinary.workspace.path).toBe(join(root, "user"));
  expect(pendingOrdinary.autoWorkspaceId).toBeUndefined();
});
