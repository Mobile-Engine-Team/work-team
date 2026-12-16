// 阶段核验：node .opencode/scripts/phase-check.mjs <runDir> --phase <2|3|4|6|7> [--target N]
// 交易日：node .opencode/scripts/phase-check.mjs --phase trading-day [--date YYYY-MM-DD]
// 短输出：每文件一行统计或一个短错误码；非法 JSON 只报错不修补。
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveSafeWorkspaceArg } from "./workspace-safe.mjs";

const die = (code, detail) => {
  console.error(`${code}${detail ? ": " + detail : ""}`);
  process.exit(1);
};

const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) {
    if (args[i + 1] && !args[i + 1].startsWith("--")) { flags[args[i]] = args[++i]; }
    else { flags[args[i]] = ""; }
  } else positional.push(args[i]);
}
const phase = flags["--phase"];
const PHASES = ["2", "3", "4", "6", "7", "trading-day"];
if (!phase || !PHASES.includes(phase) || Object.keys(flags).some((k) => !["--phase", "--target", "--date"].includes(k))) {
  console.error("usage: node phase-check.mjs <runDir> --phase <2|3|4|6|7|trading-day> [--target N] [--date YYYY-MM-DD]");
  process.exit(1);
}

const readT = (p) => readFileSync(p, "utf8").replace(/^\uFEFF/, "");
const hanzi = (s) => (s.match(/[\u4e00-\u9fff]/g) || []).length;

// ── trading-day：周末回退最近交易日（不新做节假日日历） ──
if (phase === "trading-day") {
  const raw = flags["--date"];
  let d;
  if (raw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) die("BAD_DATE", raw);
    d = new Date(raw + "T00:00:00");
    if (Number.isNaN(d.getTime())) die("BAD_DATE", raw);
  } else {
    const now = new Date();
    d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  let guard = 0;
  while (d.getDay() === 0 || d.getDay() === 6) {
    d.setDate(d.getDate() - 1);
    if (++guard > 7) die("BAD_DATE", "回退超过 7 天");
  }
  const p2 = (n) => String(n).padStart(2, "0");
  console.log(`${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`);
  process.exit(0);
}

// ── 文件阶段核验（2/3/4/6/7 均相对当次 runDir） ──
const rawRunDir = positional[0];
if (!rawRunDir) {
  console.error("usage: node phase-check.mjs <runDir> --phase <2|3|4|6|7|trading-day>");
  process.exit(1);
}
let runDir;
try {
  runDir = resolveSafeWorkspaceArg(rawRunDir, "runDir");
} catch (e) {
  die("PATH_UNSAFE", e.message);
}
if (!existsSync(runDir) || !statSync(runDir).isDirectory()) die("RUN_DIR_NOT_FOUND", runDir);

const need = (name) => {
  const p = join(runDir, name);
  if (!existsSync(p) || statSync(p).size === 0) die("MISSING_FILE", name);
  return readT(p);
};

if (phase === "2") {
  for (const name of ["10-market-report.md", "11-sentiment-report.md", "12-news-report.md", "13-fundamentals-report.md"]) {
    const t = need(name);
    const chars = hanzi(t);
    const cites = (t.match(/<cite>/g) || []).length;
    if (chars < 300) die("HANZI_LT300", `${name} chars=${chars}`);
    if (cites === 0) die("NO_CITE", name);
    console.log(`${name} chars=${chars} cites=${cites}`);
  }
  process.exit(0);
}

if (phase === "3") {
  const t = need("20-research-plan.md");
  if (!t.split("\n").find((l) => l.trim()).startsWith("# 研究经理投资建议")) die("BAD_TITLE", "首行应为 # 研究经理投资建议");
  if (!/[加仓|持有|减仓|观望|回避]/.test(t)) die("NO_KEYWORD", "缺少 加仓/持有/减仓/观望/回避");
  console.log(`OK 20-research-plan.md chars=${hanzi(t)}`);
  process.exit(0);
}

if (phase === "4") {
  const t = need("21-trader-plan.md");
  if (!t.split("\n").find((l) => l.trim()).startsWith("# 交易执行方案")) die("BAD_TITLE", "首行应为 # 交易执行方案");
  if (!/[买入|持有|卖出|加仓|减仓|观望]/.test(t)) die("NO_KEYWORD", "缺少 买入/持有/卖出/加仓/减仓/观望");
  console.log(`OK 21-trader-plan.md chars=${hanzi(t)}`);
  process.exit(0);
}

if (phase === "6") {
  const target = Number(flags["--target"] || 8000);
  if (!Number.isFinite(target) || target <= 0) die("BAD_TARGET", String(flags["--target"]));
  const t = need("30-final-report.md");
  const firstLine = t.split("\n").find((l) => l.trim());
  if (!/^# .+深度研究与投资决策报告/.test(firstLine || "")) die("BAD_TITLE", "首行应为 # <公司简称>（<代码>）深度研究与投资决策报告");
  const CHAPTERS = ["一、公司概况", "二、行业与主营业务", "三、财务状况要点", "四、技术面与市场表现", "五、新闻与舆情", "六、主要风险", "七、结论与提示"];
  const missing = CHAPTERS.filter((c) => !t.includes(c));
  if (missing.length) die("CHAPTER_MISSING", missing.join(","));
  if (!t.includes("**明确投资建议：")) die("NO_ADVICE", "第七章缺 **明确投资建议：");
  if (!t.includes("不构成投资建议")) die("NO_DISCLAIMER", "缺免责声明");
  const chars = hanzi(t);
  if (chars < target) die("HANZI_LT_TARGET", `chars=${chars} < ${target}`);
  console.log(`OK 30-final-report.md chapters=7 chars=${chars} target=${target}`);
  process.exit(0);
}

// phase 7：35 键集/合法（禁止塞进 2|3|4|6）
const t = need("35-visual-report.json");
let report;
try {
  report = JSON.parse(t);
} catch (e) {
  die("INVALID_VISUAL_JSON", e.message);
}
if (!report || typeof report !== "object" || !Array.isArray(report.sections)) {
  die("INVALID_VISUAL_JSON", "缺 sections 数组");
}
if (report.sections.length !== 7) die("BAD_SECTIONS", `sections=${report.sections.length}（应为 7）`);
const badHeading = report.sections.findIndex((s) => !s || typeof s.heading !== "string" || !s.heading.trim());
if (badHeading >= 0) die("BAD_SECTIONS", `第 ${badHeading + 1} 节缺 heading`);
const blocks = report.sections.reduce((n, s) => n + (s?.blocks?.length || 0), 0);
console.log(`OK 35-visual-report.json sections=7 blocks=${blocks} title=${report.title || ""}`);
