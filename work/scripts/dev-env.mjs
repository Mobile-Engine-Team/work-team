import { spawnSync } from "node:child_process";

// pnpm 提供真实 CLI 路径，避免依赖 Windows 对 .cmd 或 Unix 环境赋值的解释。
const pnpmEntry = process.env.npm_execpath;
if (!pnpmEntry) throw new Error("请通过 pnpm 运行开发入口。");
const isScript = /\.(?:c|m)?js$/i.test(pnpmEntry);
const result = spawnSync(
  isScript ? process.execPath : pnpmEntry,
  [...(isScript ? [pnpmEntry] : []), ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, MOBILEWORK_DEV_MODE: process.env.MOBILEWORK_DEV_MODE ?? "1" },
    windowsHide: true,
  },
);
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
