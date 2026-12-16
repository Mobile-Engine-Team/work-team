import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import path from "node:path";

const MIGRATION_SNAPSHOT_FILENAME = "migration-snapshot.v1.json";
const MIGRATION_SNAPSHOT_DONE_FILENAME = "migration-snapshot.v1.done.json";

function migrationSnapshotPath(app, done = false) {
  return path.join(
    app.getPath("userData"),
    done ? MIGRATION_SNAPSHOT_DONE_FILENAME : MIGRATION_SNAPSHOT_FILENAME,
  );
}

// Migration snapshot: one-way handoff from the last Tauri release into the
// first Electron launch. The Tauri shell writes migration-snapshot.v1.json
// into app_data_dir before it kicks off the Electron installer. Electron
// renders the workspace list / session-by-workspace preferences from it on
// first boot and then marks it .done so subsequent boots don't re-import.
// TODO(P5 移除条件):本模块只剩读侧(写侧在已下线的 Tauri 壳),属自然消亡路径——
// 当发版周期覆盖到「最后一批 Tauri 用户已全部完成一次 Electron 启动」后
// (快照只会被标记 .done 一次,不会再有新快照产生),可连 IPC channel
// mobilework:migration:read 一起删除。
export function registerMigrationIpc({ app, ipcMain }) {
  ipcMain.handle("mobilework:migration:read", async () => {
    const snapshotPath = migrationSnapshotPath(app);
    if (!existsSync(snapshotPath)) return null;
    try {
      const raw = await readFile(snapshotPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.version === 1) {
        return parsed;
      }
      return null;
    } catch (error) {
      console.warn("[migration] failed to read snapshot", error);
      return null;
    }
  });

  ipcMain.handle("mobilework:migration:ack", async () => {
    const snapshotPath = migrationSnapshotPath(app);
    const donePath = migrationSnapshotPath(app, true);
    if (!existsSync(snapshotPath)) return { ok: true, moved: false };
    try {
      await rename(snapshotPath, donePath);
      return { ok: true, moved: true };
    } catch (error) {
      console.warn("[migration] failed to rename snapshot", error);
      return { ok: false, moved: false };
    }
  });
}
