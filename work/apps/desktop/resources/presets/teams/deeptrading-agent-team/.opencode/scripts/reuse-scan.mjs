// 整次产物复用扫描：node .opencode/scripts/reuse-scan.mjs <ticker> <trade_date> [scanRoot]
// 扫描 scanRoot（默认 tmp/trading-workspace）下各 run：00-input.json 的 ticker+trade_date 匹配
// 且 10/11/12/13/20/21/30 七文件齐全 → 输出命中目录（每行一个）；无命中输出 NO_HIT。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveSafeWorkspaceArg } from "./workspace-safe.mjs";

const die = (code, detail) => {
  console.error(`${code}${detail ? ": " + detail : ""}`);
  process.exit(1);
};

const args = process.argv.slice(2);
if (args.length < 2 || args.length > 3 || args.some((a) => a.startsWith("--"))) {
  console.error("usage: node reuse-scan.mjs <ticker> <trade_date> [scanRoot]");
  process.exit(1);
}
const [ticker, tradeDate, rawRoot = "tmp/trading-workspace"] = args;
if (!/^\d{6}$/.test(ticker)) die("BAD_TICKER", ticker);
if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) die("BAD_DATE", tradeDate);

let root;
try {
  root = resolveSafeWorkspaceArg(rawRoot, "scanRoot");
} catch (e) {
  die("PATH_UNSAFE", e.message);
}
if (!existsSync(root) || !statSync(root).isDirectory()) die("SCAN_ROOT_NOT_FOUND", root);

const REQUIRED = [
  "10-market-report.md",
  "11-sentiment-report.md",
  "12-news-report.md",
  "13-fundamentals-report.md",
  "20-research-plan.md",
  "21-trader-plan.md",
  "30-final-report.md",
];

const hits = [];
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(root, entry.name);
  const inputPath = join(dir, "00-input.json");
  if (!existsSync(inputPath)) continue;
  let input;
  try {
    input = JSON.parse(readFileSync(inputPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    continue;
  }
  if (input?.ticker !== ticker || input?.trade_date !== tradeDate) continue;
  const missing = REQUIRED.filter((f) => {
    const p = join(dir, f);
    return !existsSync(p) || statSync(p).size === 0;
  });
  if (missing.length === 0) hits.push(dir);
}

if (!hits.length) die("NO_HIT", `${ticker} ${tradeDate}`);
hits.forEach((d) => console.log(d));
