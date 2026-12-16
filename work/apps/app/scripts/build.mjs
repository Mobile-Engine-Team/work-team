// 按 MOBILEWORK_ENV（prod|uat）为渲染层构建选择 Vite mode，加载对应的 env 文件：
//
//   prod（或未设置） → vite build --mode prod   → .env.prod（个人覆盖 .env.prod.local，gitignored）
//   uat              → vite build --mode uat   → .env.uat（个人覆盖 .env.uat.local，gitignored）
//
// 与 apps/desktop 的运行时 env（.env.prod / .env.uat，见 scripts/desktop-env-file.cjs）
// 同名对齐：打包链路 electron-build.mjs → `pnpm --filter @mobilework/app build` 会透传
// MOBILEWORK_ENV，所以 `MOBILEWORK_ENV=uat pnpm package:electron` 时渲染层烤入的就是
// uat 配置。非法值当场报错，不静默回落——用错环境的配置比直接失败更难排查。
//
// 注意：显式指定 mode 后 Vite 只加载同名 env 文件，.env.prod / .env.uat 都必须是完整配置。

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raw = (process.env.MOBILEWORK_ENV ?? "").trim().toLowerCase();
if (raw && raw !== "prod" && raw !== "uat") {
  console.error(
    `[build] MOBILEWORK_ENV="${process.env.MOBILEWORK_ENV}" 不支持，只能是 prod | uat（不设置等同 prod）。`,
  );
  process.exit(1);
}
const mode = raw || "prod";

// vite 的 exports 不暴露 ./bin/vite.js，从 package.json 定位包根再拼 bin 路径。
const nodeRequire = createRequire(import.meta.url);
const viteBin = join(dirname(nodeRequire.resolve("vite/package.json")), "bin", "vite.js");

const result = spawnSync(process.execPath, [viteBin, "build", "--mode", mode], {
  stdio: "inherit",
});
if (result.error) throw result.error;
const status = result.status ?? 1;
if (status !== 0) process.exit(status);

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const browserDocument = join(
  appRoot,
  "dist",
  "src",
  "react-app",
  "domains",
  "browser",
  "browser.html",
);
if (!existsSync(browserDocument)) {
  console.error(`[build] Browser document missing from ${mode} output: ${browserDocument}`);
  process.exit(1);
}
console.log(`[build] Browser document verified for ${mode}: ${browserDocument}`);
