import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDesktopPathContext, desktopPathHostEnv } from "../../apps/desktop/electron/desktop-path-context.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const data = resolve(process.env.MC_SDK_DATA_ROOT ?? resolve(root, "outputs/mc-sdk-desktop"));
await mkdir(data, { recursive: true });
const context = createDesktopPathContext({ systemHomeDir: resolve(data, "home"), userDataDir: resolve(data, "electron"), dev: true });
const hostEnv = desktopPathHostEnv(context);
const workspace = resolve(process.env.MC_SDK_WORKSPACE_ROOT ?? resolve(data, "workspace"));
await mkdir(workspace, { recursive: true });
if (!existsSync(hostEnv.MOBILEWORK_SERVER_CONFIG)) {
  await mkdir(dirname(hostEnv.MOBILEWORK_SERVER_CONFIG), { recursive: true });
  await writeFile(hostEnv.MOBILEWORK_SERVER_CONFIG, JSON.stringify({
    host: "127.0.0.1", authorizedRoots: [workspace],
    workspaces: [{ id: "ws_mc_sdk_chat", path: workspace, name: "引擎验证", isDefault: true, workspaceType: "local" }],
  }, null, 2));
}
const child = spawn(process.execPath, [resolve(root, "apps/desktop/scripts/electron-dev.mjs")], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    MOBILEWORK_DEV_MODE: "1",
    MOBILEWORK_MC_SDK_ENTRY: fileURLToPath(new URL("./serve.ts", import.meta.url)),
    MOBILEWORK_MC_SDK_HOME: resolve(data, "home"),
    MOBILEWORK_ELECTRON_USERDATA: resolve(data, "electron"),
    MOBILEWORK_DATA_DIR: resolve(data, "data"),
    MOBILEWORK_SERVER_CONFIG: hostEnv.MOBILEWORK_SERVER_CONFIG,
    PORT: process.env.PORT ?? "5189",
  },
});
child.once("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.once("exit", (code) => { process.exitCode = code ?? 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
