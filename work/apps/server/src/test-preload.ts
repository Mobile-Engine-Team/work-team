/**
 * `bun test` 预加载（`bunfig.toml` 的 `[test] preload`，**只作用于测试**，不影响 `bun run`）：
 * 把 cwd 切到一个一次性临时目录。
 *
 * 为什么需要：服务端部分运行期状态会按 workspaceRoot 或 cwd 落盘。
 * 测试一律在一次性临时 cwd 下运行，避免定时任务和后台服务把产物写进包目录，
 * 也避免不同测试文件共享本机工作区状态。
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.chdir(mkdtempSync(join(tmpdir(), "mobilework-server-test-cwd-")));
