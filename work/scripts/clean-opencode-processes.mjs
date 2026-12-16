// 清除本机残留的 opencode 引擎进程 + 死掉的 Flock 锁目录。
//
// 背景:opencode 引擎(`opencode serve` sidecar)异常退出(Ctrl+C 硬退、崩溃)后
// 进程残留;多个残留实例共享同一 XDG state,会互抢插件安装锁(Flock:
// <xdg-state>/opencode/locks/*.lock),导致新引擎的 instance bootstrap 永久卡死
// (启动遮罩转圈、模型列表「正在加载/正在尝试」)。桌面端启动时已会自动清理本包
// sidecar 与死锁,本脚本是手工兜底:杀掉本机所有 `opencode* serve` 进程并清掉
// 已死持锁者的锁目录。
//
// Usage: pnpm clean:opencode
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { MOBILEWORK_DIR_NAME, resolveMobileworkDirName } from "../packages/mobilework-paths/index.mjs";

const { ALL_IDENTITIES } = createRequire(import.meta.url)("../apps/desktop/electron/app-identity.cjs");

// 与 apps/desktop/electron/runtime.mjs commandMatchesPackagedSidecar 同一条规则。
const SERVE_PATTERN = /(?:^|[/\\])opencode[^/\\\s]*\s+serve\b/;
// 与 opencode core/src/util/flock.ts 默认 staleMs 对齐:最新 mtime 超过 60s 即死锁。
const FLOCK_STALE_MS = 60_000;

function listServeProcesses() {
  if (process.platform === "win32") {
    const ps = spawnSync(
      "powershell",
      ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"],
      { encoding: "utf8" },
    );
    let rows = [];
    try {
      const parsed = JSON.parse(ps.stdout ?? "[]");
      rows = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
    return rows
      .map((row) => ({ pid: Number(row.ProcessId), command: String(row.CommandLine ?? "") }))
      .filter((proc) => Number.isFinite(proc.pid) && SERVE_PATTERN.test(proc.command));
  }
  const result = spawnSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" });
  const pids = [];
  for (const row of String(result.stdout ?? "").split(/\r?\n/)) {
    const match = row.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2] ?? "";
    if (pid === process.pid) continue;
    if (SERVE_PATTERN.test(command)) pids.push({ pid, command });
  }
  return pids;
}

function kill(pid, signal) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(pid, signal);
  } catch {
    // 已退出或非本用户进程。
  }
}

// 已知锁根:各身份数据根下的 xdg/state（目录名取自 app-identity.cjs，含旧版 electron-dev），
// 以及用户全局 opencode CLI 的 ~/.local/state。
function* lockRoots() {
  const home = os.homedir();
  const identityRoots = new Set([
    path.join(home, MOBILEWORK_DIR_NAME),
    ...ALL_IDENTITIES.map((identity) => path.join(home, identity.dataDirName)),
    path.join(home, resolveMobileworkDirName(process.env)),
  ]);
  for (const mobileworkRootDir of identityRoots) {
    const queue = [{ dir: mobileworkRootDir, depth: 0 }];
    while (queue.length > 0) {
      const { dir, depth } = queue.shift();
      if (depth > 5) continue;
      let names;
      try {
        names = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of names) {
        if (!entry.isDirectory()) continue;
        const full = path.join(dir, entry.name);
        if (entry.name === "locks" && path.basename(dir) === "opencode" && path.basename(path.dirname(dir)) === "state") {
          yield full;
          continue;
        }
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  const cliLocks = path.join(home, ".local", "state", "opencode", "locks");
  if (existsSync(cliLocks)) yield cliLocks;
}

function cleanDeadLocks({ force }) {
  const removed = [];
  const skipped = [];
  for (const root of lockRoots()) {
    let names;
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".lock") && !name.endsWith(".breaker")) continue;
      const dir = path.join(root, name);
      const mtimeOrNull = (file) => {
        try {
          return statSync(file).mtimeMs;
        } catch {
          return null;
        }
      };
      const freshest = Math.max(
        mtimeOrNull(path.join(dir, "heartbeat")) ?? 0,
        mtimeOrNull(path.join(dir, "meta.json")) ?? 0,
        mtimeOrNull(dir) ?? 0,
      );
      // force:刚杀完所有 serve 进程,锁全部变死锁,直接清。
      if (!force && freshest > 0 && Date.now() - freshest <= FLOCK_STALE_MS) {
        skipped.push(dir);
        continue;
      }
      try {
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
      } catch {
        skipped.push(dir);
      }
    }
  }
  return { removed, skipped };
}

const procs = listServeProcesses();
if (procs.length === 0) {
  console.log("[clean:opencode] 没有残留 opencode serve 进程。");
} else {
  console.log(`[clean:opencode] 发现 ${procs.length} 个 opencode serve 进程:`);
  for (const proc of procs) console.log(`  pid=${proc.pid}  ${proc.command.slice(0, 120)}`);
  for (const proc of procs) kill(proc.pid, "SIGTERM");
  // 给 SIGTERM 1 秒优雅退出窗口,再补 SIGKILL。
  spawnSync("node", ["-e", "setTimeout(() => {}, 1000)"], { stdio: "ignore" });
  const survivors = listServeProcesses().map((proc) => proc.pid);
  for (const pid of survivors) kill(pid, "SIGKILL");
  console.log(`[clean:opencode] 已终止 ${procs.length} 个进程。`);
}

const { removed, skipped } = cleanDeadLocks({ force: procs.length > 0 });
for (const dir of removed) console.log(`[clean:opencode] 清理死锁 ${dir}`);
if (skipped.length > 0) {
  console.log(`[clean:opencode] ${skipped.length} 个锁目录心跳仍活跃(有在跑实例),未动。`);
}
