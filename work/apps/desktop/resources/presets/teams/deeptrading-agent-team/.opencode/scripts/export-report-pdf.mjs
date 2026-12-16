// PDF 导出脚本（自包含，不依赖宿主技能）：node .opencode/scripts/export-report-pdf.mjs <runDir>
// 40-report.html → 45-report.pdf：探测本机 Chrome/Edge，无头 print-to-pdf（模板 ECharts 为 SVG renderer，文本随字体内嵌）。
// 失败策略：BROWSER_NOT_FOUND / PDF_EXPORT_FAILED 等报错退出（exit 1），由调用方 publish.mjs 降级为 WARN——不阻塞 HTML 交付。
// 浏览器可用 CHROME_PATH 环境变量显式指定。
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveSafeWorkspaceArg } from "./workspace-safe.mjs";

const die = (code, detail) => {
  console.error(`${code}${detail ? ": " + detail : ""}`);
  process.exit(1);
};

const rawRunDir = process.argv[2];
if (!rawRunDir) {
  console.error("usage: node export-report-pdf.mjs <runDir>");
  process.exit(1);
}
let runDir;
try {
  runDir = resolveSafeWorkspaceArg(rawRunDir, "runDir");
} catch (e) {
  die("PATH_UNSAFE", e.message);
}
if (!existsSync(runDir) || !statSync(runDir).isDirectory()) die("RUN_DIR_NOT_FOUND", runDir);

const htmlPath = join(runDir, "40-report.html");
if (!existsSync(htmlPath)) die("MISSING_INPUT", "40-report.html（先跑 publish.mjs 渲染步）");
const htmlBytes = statSync(htmlPath).size;
if (htmlBytes < 30720) die("HTML_TOO_SMALL", `${htmlBytes}B（疑似渲染失败产物）`);

// ── 浏览器候选：CHROME_PATH > Chrome > Edge > Linux/macOS 常见路径 ──
const CANDIDATES = process.env.CHROME_PATH
  ? [process.env.CHROME_PATH]
  : [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ];
const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) {
  die(
    "BROWSER_NOT_FOUND",
    "未找到 Chrome/Edge（可设 CHROME_PATH 指定浏览器可执行文件路径）",
  );
}

const pdfPath = join(runDir, "45-report.pdf");
// file URL 需 percent-encode 非 ASCII（用户目录可能含中文）；encodeURI 保留 :/ 等
const htmlUrl = encodeURI("file:///" + resolve(htmlPath).replace(/\\/g, "/"));
const args = [
  "--headless",
  "--disable-gpu",
  "--no-sandbox",
  "--no-pdf-header-footer", // 新版 Chrome/Edge
  "--print-to-pdf-no-header", // 旧版兼容别名（未知旗标会被忽略）
  "--virtual-time-budget=30000", // 等 ECharts(SVG)/marked 渲染完
  `--print-to-pdf=${resolve(pdfPath)}`,
  htmlUrl,
];
const res = spawnSync(browser, args, { timeout: 120000 });
if (res.error) die("PDF_EXPORT_FAILED", res.error.message);
if (res.status !== 0 || !existsSync(pdfPath) || statSync(pdfPath).size < 10240) {
  const errText = (res.stderr ? res.stderr.toString() : "").trim().split(/\r?\n/)[0] || "";
  die(
    "PDF_EXPORT_FAILED",
    `exit=${res.status} size=${existsSync(pdfPath) ? statSync(pdfPath).size : 0}B ${errText}`.trim(),
  );
}

// ── 中文字体检计（仅 WARN，不判失败）：PDF 应内嵌字体 ──
const buf = readFileSync(pdfPath);
const latin = buf.toString("latin1");
const cjkFontHint = /(YaHei|YaHeiUI|SimSun|SimHei|KaiTi|NotoSansCJK|SourceHan|PingFang|Heiti|SongTi|WenQuanYi|MSJhengHei|FangSong)/i;
if (!cjkFontHint.test(latin) && !latin.includes("/Font")) {
  console.error("WARN NO_CJK_FONT: PDF 未检出内嵌字体，请人工核验中文渲染");
}

console.log(`OK pdf=${statSync(pdfPath).size}B -> ${pdfPath}`);
