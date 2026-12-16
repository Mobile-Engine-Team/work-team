// 财经交付链一键发布脚本：node .opencode/scripts/publish.mjs <runDir>
// 顺序：cite 后处理(30 原地改写) → 正文占位填充(35) → stats① → 模板渲染(40-report.html) → stats② → runDir 内 *.html 变体扫描 → PDF 导出(45-report.pdf，失败降级 WARN 不阻塞)。
// 契约（冻结，勿改）：cite 产物不建 22-references.json；占位符 __CH{汉字}_{n}__；渲染产物仅 40-report.html；七模板占位符；
//   UTF-8 无 BOM；不依赖 __REPORT_READY__（财经 tpl 无该标记）；PDF 由包内 export-report-pdf.mjs 自包含导出。
// 库链（011 裁分支，禁止下载）：包内 .opencode/lib → runDir/99-url-cache/lib 缓存；两处皆缺 → LIB_MISSING 报错退出（人工重装包）。
// 35 非法时只报错（INVALID_VISUAL_JSON），由团长按纪律用原参数重派 trading-visual-report 整体重写；本脚本禁字符级修补、禁降级结构。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { resolveSafeWorkspaceArg } from "./workspace-safe.mjs";

const SLUG = "deeptrading-agent-team";
const CHAPTERS = ["一、", "二、", "三、", "四、", "五、", "六、", "七、"];
const ORDER = "一二三四五六七";
const PLACEHOLDER_RE = /__(?:TITLE|VISUAL_REPORT_JSON|REFERENCES_JSON|STATS_JSON|FILES_JSON|MARKED_JS|ECHARTS_JS)__/;

const die = (code, detail) => {
  console.error(`${code}${detail ? ": " + detail : ""}`);
  process.exit(1);
};
const readT = (p) => readFileSync(p, "utf8").replace(/^\uFEFF/, "");
const parseJsonFile = (p, code, hint) => {
  try {
    return JSON.parse(readT(p));
  } catch (e) {
    die(code, `${p}: ${e.message}${hint ? `（${hint}）` : ""}`);
  }
};
const fmtTime = (ms) => {
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const rawRunDir = process.argv[2];
if (!rawRunDir) {
  console.error("usage: node publish.mjs <runDir>");
  process.exit(1);
}
let runDir;
try {
  runDir = resolveSafeWorkspaceArg(rawRunDir, "runDir");
} catch (e) {
  die("PATH_UNSAFE", e.message);
}
if (!existsSync(runDir) || !statSync(runDir).isDirectory()) die("RUN_DIR_NOT_FOUND", runDir);
// env 前置检查：在任何落盘改写（30 cite / 35 填充 / 50 stats）之前失败，避免半成品
if (!process.env.MOBILEWORK_EXPERTS_DIR) {
  die("PKG_ROOT_ENV_MISSING", "MOBILEWORK_EXPERTS_DIR 未注入（须走 installTeam 路径召唤）");
}

const mdPath = join(runDir, "30-final-report.md");
const visualPath = join(runDir, "35-visual-report.json");
const inputPath = join(runDir, "00-input.json");
for (const [p, name] of [[mdPath, "30-final-report.md"], [visualPath, "35-visual-report.json"], [inputPath, "00-input.json"]]) {
  if (!existsSync(p)) die("MISSING_INPUT", name);
}

// ── 1. cite 后处理：30 原地改写（<cite>URL</cite> → [N]，文末追加 ## 引用来源） ──
const urlTitle = new Map();
for (const f of readdirSync(runDir).filter((n) => n.endsWith("-report.meta.json")).sort()) {
  let meta;
  try {
    meta = JSON.parse(readT(join(runDir, f)));
  } catch {
    continue;
  }
  for (const field of ["high_quality_urls", "low_quality_urls", "new_urls_this_round", "sources"]) {
    const items = meta?.[field];
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      if (typeof it === "string") {
        if (!urlTitle.has(it)) urlTitle.set(it, "");
      } else if (it && typeof it === "object" && it.url) {
        if (!urlTitle.has(it.url)) {
          urlTitle.set(it.url, String(it.title ?? "").replace(/[\r\n]+/g, " ").trim());
        }
      }
    }
  }
}
let body = readT(mdPath);
const urlIndex = new Map();
const urlOrder = [];
let citeTotal = 0;
const hasAppendix = body.includes("## 引用来源");
const hasCites = /<cite>/.test(body);
if (hasAppendix && !hasCites) {
  // 幂等护栏：失败重试（LIB_MISSING / VARIANT_HTML 修复后重跑）时 cite 步已完成——保留原附录，不重复追加
  citeTotal = 0;
} else {
  if (hasAppendix) body = body.slice(0, body.indexOf("## 引用来源"));
  body = body.replace(/<cite>([^<]+)<\/cite>/g, (_, url) => {
    citeTotal++;
    if (!urlIndex.has(url)) {
      urlIndex.set(url, urlOrder.length + 1);
      urlOrder.push(url);
    }
    return `[${urlIndex.get(url)}]`;
  });
  let refAppendix = "\r\n---\r\n\r\n## 引用来源\r\n\r\n";
  urlOrder.forEach((url, i) => {
    const title = urlTitle.get(url) || "";
    refAppendix += title ? `${i + 1}. [${title}](${url})\r\n\r\n` : `${i + 1}. <${url}>\r\n\r\n`;
  });
  body += refAppendix;
  writeFileSync(mdPath, body, "utf8");
}

// ── 2. 正文占位填充：按「一、…七、」切章、### 切子节 → __CH{汉字}_{n}__，注入 topic/current_date ──
let mdBody = body;
const cutIdx = mdBody.indexOf("## 引用来源");
if (cutIdx >= 0) mdBody = mdBody.slice(0, cutIdx);
const contentMap = new Map();
for (let c = 0; c < CHAPTERS.length; c++) {
  const ch = ORDER[c];
  const prefix = CHAPTERS[c];
  const startIdx = mdBody.indexOf(prefix);
  if (startIdx < 0) continue;
  let endIdx = mdBody.length;
  for (let c2 = c + 1; c2 < CHAPTERS.length; c2++) {
    const nextIdx = mdBody.indexOf(CHAPTERS[c2], startIdx + 2);
    if (nextIdx >= 0) {
      endIdx = nextIdx;
      break;
    }
  }
  const chapterText = mdBody.slice(startIdx, endIdx);
  const subSplits = chapterText.split(/^### /m);
  const intro = (subSplits[0] || "").trim();
  const subSections = subSplits.slice(1).map((s) => "### " + s.trim());
  if (subSections.length === 0) {
    contentMap.set(`__CH${ch}_1__`, chapterText.trim());
  } else {
    subSections.forEach((sub, j) => {
      const ph = `__CH${ch}_${j + 1}__`;
      contentMap.set(ph, j === 0 && intro ? intro + "\r\n\r\n" + sub : sub);
    });
  }
}
const report = parseJsonFile(
  visualPath,
  "INVALID_VISUAL_JSON",
  "按团长纪律用原参数重派 trading-visual-report 整体重写，禁字符级修补、禁降级结构",
);
if (!report || typeof report !== "object" || !Array.isArray(report.sections)) {
  die("INVALID_VISUAL_JSON", "35-visual-report.json 缺 sections 数组（重派 trading-visual-report 重写）");
}
if (report.sections.length !== 7) {
  die("INVALID_VISUAL_JSON", `sections=${report.sections.length}（应为 7，禁降级单 section）`);
}
let replaced = 0;
for (const section of report.sections) {
  for (const block of section?.blocks ?? []) {
    if (block.type === "markdown" && contentMap.has(String(block.content))) {
      block.content = contentMap.get(String(block.content));
      replaced++;
    }
  }
}
const inputObj = parseJsonFile(inputPath, "INVALID_INPUT_JSON");
report.topic = `${inputObj.company_name}（${inputObj.ticker}）`;
report.current_date = inputObj.trade_date;
writeFileSync(visualPath, JSON.stringify(report, null, 2), "utf8");

// ── 3/5. 统计（两段式：渲染前①注入 stats 卡；渲染后②供交付清单） ──
const statsPath = join(runDir, "50-stats.json");
function computeStats() {
  const startStat = statSync(inputPath);
  const startMs = startStat.birthtimeMs > 0 ? startStat.birthtimeMs : startStat.mtimeMs;
  let endMs = 0;
  for (const f of readdirSync(runDir, { withFileTypes: true })) {
    if (!f.isFile()) continue;
    const m = statSync(join(runDir, f.name)).mtimeMs;
    if (m > endMs) endMs = m;
  }
  const durationSec = Math.round((endMs - startMs) / 1000);
  const durationMin = Math.round((durationSec / 60) * 10) / 10;
  const mdText = readT(mdPath);
  const clean = mdText
    .replace(/\[\d+\]/g, "")
    .replace(/https?:\/\/[^)\s]+/g, "")
    .replace(/[#|>`*_\-\[\]()]/g, " ");
  const chineseChars = (clean.match(/[\u4e00-\u9fa5]/g) || []).length;
  const citeCount = (mdText.match(/\[\d+\]/g) || []).length;
  const uniqueUrls = (mdText.match(/^\d+\.\s+(?:\[[^\]]+\]\([^)]+\)|<[^>]+>)/gm) || []).length;
  const analystWords = {};
  for (const [name, prefix] of [
    ["market", "10-market"],
    ["sentiment", "11-sentiment"],
    ["news", "12-news"],
    ["fundamentals", "13-fundamentals"],
  ]) {
    const f = join(runDir, `${prefix}-report.md`);
    analystWords[name] = existsSync(f)
      ? (readT(f).replace(/[#|>`*_\-\[\]()]/g, " ").match(/[\u4e00-\u9fa5]/g) || []).length
      : 0;
  }
  let totalChars = 0;
  for (const f of readdirSync(runDir, { withFileTypes: true })) {
    if (f.isFile() && (f.name.endsWith(".md") || f.name.endsWith(".json"))) {
      totalChars += statSync(join(runDir, f.name)).size;
    }
  }
  const estTotalTokens = Math.round(totalChars / 3.5);
  let sectionCount = 0;
  for (const ch of CHAPTERS) {
    if (mdText.indexOf(ch) >= 0) sectionCount++;
  }
  const stats = {
    workspace: basename(runDir),
    ticker: inputObj.ticker,
    company_name: inputObj.company_name,
    trade_date: inputObj.trade_date,
    duration_seconds: durationSec,
    duration_minutes: durationMin,
    start_time: fmtTime(startMs),
    end_time: fmtTime(endMs),
    final_report_chinese_chars: chineseChars,
    analyst_report_chars: analystWords,
    pipeline_estimated_tokens: estTotalTokens,
    chapter_count: sectionCount,
    citation_count: citeCount,
    unique_reference_count: uniqueUrls,
    intermediate_files_bytes: totalChars,
  };
  writeFileSync(statsPath, JSON.stringify(stats, null, 2), "utf8");
  return stats;
}
computeStats(); // stats①（渲染前，供模板统计卡注入）

// ── 4. 模板渲染：包根经 MOBILEWORK_EXPERTS_DIR 双候选解析；库链仅 包内 lib → workspace 缓存 ──
const envRoot = process.env.MOBILEWORK_EXPERTS_DIR; // env 空值已在入口拦截
const tplRel = join(".opencode", "agents", "templates", "report.html.tpl");
let tplPath = null;
let pkgRoot = null;
for (const kind of ["preset", "installed"]) {
  const p = join(envRoot, kind, SLUG, tplRel);
  if (existsSync(p)) {
    tplPath = p;
    pkgRoot = join(envRoot, kind, SLUG);
    break;
  }
}
if (!tplPath) die("TEMPLATE_NOT_FOUND", `${envRoot}\\{preset|installed}\\${SLUG}\\${tplRel}`);
const cacheLibDir = join(runDir, "99-url-cache", "lib");
mkdirSync(cacheLibDir, { recursive: true });
const libJs = {};
for (const [ph, file] of [
  ["__MARKED_JS__", "marked.min.js"],
  ["__ECHARTS_JS__", "echarts.min.js"],
]) {
  const cache = join(cacheLibDir, file);
  const pkg = join(pkgRoot, ".opencode", "lib", file);
  const usable = (p) => existsSync(p) && statSync(p).size >= 1024;
  if (!usable(cache) && usable(pkg)) copyFileSync(pkg, cache);
  if (!usable(cache)) {
    die("LIB_MISSING", `${file} 包内 .opencode/lib 与 workspace 缓存均缺失或过小；人工重装预置包（禁止联网下载）`);
  }
  libJs[ph] = readT(cache);
}
const reportJson = readT(visualPath); // 已含 topic/current_date（填充步写回）
const refs = [];
const refsIdx = body.indexOf("## 引用来源");
if (refsIdx >= 0) {
  const refSection = body.slice(refsIdx);
  const refRe = /^\s*(\d+)\.\s+(?:\[([^\]]+)\]\(([^)]+)\)|<([^>]+)>)/gm;
  let m;
  while ((m = refRe.exec(refSection))) {
    refs.push(m[2] !== undefined ? { n: Number(m[1]), title: m[2], url: m[3] } : { n: Number(m[1]), title: "", url: m[4] });
  }
}
const title = report.title || "A股研究报告";
const statsJson = existsSync(statsPath) ? readT(statsPath) : "{}";
const sizeText = (len) =>
  len > 1048576 ? `${(len / 1048576).toFixed(1)}MB` : len > 1024 ? `${Math.round(len / 1024)}KB` : `${len}B`;
const files = readdirSync(runDir, { withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => {
    const size = statSync(join(runDir, f.name)).size;
    return { name: f.name, sizeText: sizeText(size), path: f.name };
  })
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
const safeJson = (s) => s.replace(/<\/script>/gi, "<\\/script>");
// 注意：一律函数式替换（替换串含 marked/echarts 与 JSON，内部 $& 等序列按字面注入）
const tpl = readT(tplPath);
let html = tpl
  .replaceAll("__TITLE__", () => title)
  .replaceAll("__VISUAL_REPORT_JSON__", () => safeJson(reportJson))
  .replaceAll("__REFERENCES_JSON__", () => safeJson(JSON.stringify(refs)))
  .replaceAll("__STATS_JSON__", () => safeJson(statsJson))
  .replaceAll("__FILES_JSON__", () => safeJson(JSON.stringify(files)))
  .replaceAll("__MARKED_JS__", () => libJs["__MARKED_JS__"])
  .replaceAll("__ECHARTS_JS__", () => libJs["__ECHARTS_JS__"]);
if (PLACEHOLDER_RE.test(html)) die("PLACEHOLDER_LEFTOVER", html.match(PLACEHOLDER_RE)[0]);
const outPath = join(runDir, "40-report.html");
writeFileSync(outPath, html, "utf8");
const htmlBytes = statSync(outPath).size;
if (htmlBytes < 30720) console.error(`WARN HTML_LT_30KB: ${htmlBytes}B`);

const stats2 = computeStats(); // stats②（渲染后，供交付清单）

// ── 6. 变体扫描：仅当次 runDir 内 *.html，允许名单仅 40-report.html ──
const variants = readdirSync(runDir).filter((f) => f.toLowerCase().endsWith(".html") && f !== "40-report.html");
if (variants.length) die("VARIANT_HTML", variants.join(", "));

// ── 7. PDF 导出（包内 export-report-pdf.mjs 自包含；失败降级 WARN，不阻塞 HTML 交付） ──
let pdfNote = "pdf=WARN";
{
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const pdfRes = spawnSync(process.execPath, [join(scriptDir, "export-report-pdf.mjs"), runDir], {
    timeout: 180000,
  });
  if (pdfRes.status === 0) {
    const okLine = (pdfRes.stdout ? pdfRes.stdout.toString() : "")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("OK"))
      .pop();
    pdfNote = okLine ? `pdf=${okLine.replace(/^OK\s*/, "").split(/\s*->\s*/)[0]}` : "pdf=OK";
  } else {
    const firstErr = (pdfRes.stderr ? pdfRes.stderr.toString() : "").split(/\r?\n/)[0] || `exit=${pdfRes.status}`;
    console.error(`WARN PDF_EXPORT_SKIPPED: ${firstErr}（HTML 交付不受影响；浏览器可用 CHROME_PATH 指定后重跑）`);
  }
}

console.log(
  `OK cite=${citeTotal} fill=${replaced}/${contentMap.size} refs=${refs.length} html=${htmlBytes}B ${pdfNote} ` +
    `stats=${stats2.final_report_chinese_chars}字/${stats2.pipeline_estimated_tokens}tok -> ${outPath}`,
);
