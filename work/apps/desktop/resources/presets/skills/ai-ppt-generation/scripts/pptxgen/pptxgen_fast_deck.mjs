/**
 * OPT-TE-05：快速档 PptxGenJS · 瘦壳构件库 + 配图。
 * 公众版三模板：biz←cmint / report←simple / tech←tech。
 * 封面/尾页展示统一（teleagent 口径：眉题+主标题+饰条+元信息）；目录/内容叠底图。
 * 整本一页 CONTENTS。html2pptx 退路保留。
 *
 * node pptxgen_fast_deck.mjs --project <dir> --template <id> --out <deck.pptx> [--font "Microsoft YaHei"]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pptxgen from "pptxgenjs";
import { drawLayout, inch } from "./layouts.mjs";
import { recipeOf, brandColors, TYPE, COVER_FONT } from "./recipes.mjs";
import {
 LEGACY_H,
 canvasOf,
 syOf,
 slotFromGeom,
 addCanvasBg,
 paintFastContentChrome,
 paintFastContentsPage,
} from "./slim_chrome.mjs";

const PptxGenJS = pptxgen.default || pptxgen;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(__dirname, "../..");

/** 封面/尾页嵌入上限：超过则压成 JPEG（不改技能包原图） */
const SHELL_RASTER_MAX_BYTES = 400 * 1024;

function readJson(p) {
 return JSON.parse(fs.readFileSync(p, "utf8"));
}

function argValue(argv, name, fallback = null) {
 const i = argv.indexOf(name);
 if (i < 0 || i + 1 >= argv.length) return fallback;
 return argv[i + 1];
}

function resolveAsset(skillRoot, projectRoot, rel) {
 if (!rel) return null;
 const clean = String(rel).replace(/^\.\.\//, "").replace(/^\.\//, "");
 const candidates = [
 path.join(projectRoot, clean),
 path.join(skillRoot, clean),
 path.join(projectRoot, "assets", path.basename(clean)),
 path.join(skillRoot, "assets", path.basename(clean)),
 ];
 for (const c of candidates) {
 if (fs.existsSync(c)) return c;
 }
 return null;
}

/**
 * 大壳图（封面/尾）压成 JPEG 再嵌入，避免同图 2～3MB×N 拖垮成片体积。
 * 失败则退回原路径（fail-open）。
 */
function liteRasterForEmbed(absPath, projectRoot) {
 if (!absPath || !fs.existsSync(absPath)) return null;
 let st;
 try {
 st = fs.statSync(absPath);
 } catch {
 return absPath;
 }
 if (st.size <= SHELL_RASTER_MAX_BYTES) return absPath;
 const cacheDir = path.join(projectRoot, ".temp", "fast_chrome");
 fs.mkdirSync(cacheDir, { recursive: true });
 const base = path.basename(absPath).replace(/\.[^.]+$/, "");
 const out = path.join(cacheDir, `${base}.lite.jpg`);
 try {
 if (
 fs.existsSync(out) &&
 fs.statSync(out).mtimeMs >= st.mtimeMs &&
 fs.statSync(out).size > 0 &&
 fs.statSync(out).size <= SHELL_RASTER_MAX_BYTES
 ) {
 return out;
 }
 } catch {
 /* rebuild */
 }
 // cover-crop 到 1280×720（禁止 thumbnail 把宽幅图压成 1280×498 变形）
 const py = [
 "import sys",
 "from PIL import Image",
 "src, dst = sys.argv[1], sys.argv[2]",
 "im = Image.open(src).convert('RGB')",
 "tw, th = 1280, 720",
 "sw, sh = im.size",
 "scale = max(tw / sw, th / sh)",
 "nw, nh = max(1, int(sw * scale)), max(1, int(sh * scale))",
 "im = im.resize((nw, nh), Image.Resampling.LANCZOS)",
 "left, top = (nw - tw) // 2, (nh - th) // 2",
 "im = im.crop((left, top, left + tw, top + th))",
 "im.save(dst, 'JPEG', quality=78, optimize=True)",
 ].join("; ");
 const r = spawnSync("python", ["-c", py, absPath, out], {
 encoding: "utf8",
 windowsHide: true,
 });
 if (r.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) {
 return out;
 }
 return absPath;
}

/**
 * beta 封面/尾：白底 + 城市图浅洗（上 540）+ 三色楔形（对齐质量档 render_cover/render_end）。
 * 返回合成 JPEG 路径；失败则 null。
 */
function composeBetaShellRaster(photoPath, projectRoot, role, colors) {
 if (!photoPath || !fs.existsSync(photoPath)) return null;
 const cacheDir = path.join(projectRoot, ".temp", "fast_chrome");
 fs.mkdirSync(cacheDir, { recursive: true });
 const out = path.join(cacheDir, `beta_${role}_shell.jpg`);
 const primary = String(colors?.primary || "#2F6FB0").replace(/^#/, "");
 const secondary = String(colors?.secondary_accent || "#8AABC8").replace(/^#/, "");
 const py = [
 "import sys",
 "from PIL import Image, ImageDraw",
 "src, dst, primary, secondary = sys.argv[1:5]",
 "W, H, PH = 1280, 720, 540",
 "canvas = Image.new('RGB', (W, H), '#FFFFFF')",
 "photo = Image.open(src).convert('RGB')",
 "sw, sh = photo.size",
 "scale = max(W / sw, PH / sh)",
 "nw, nh = max(1, int(sw * scale)), max(1, int(sh * scale))",
 "photo = photo.resize((nw, nh), Image.Resampling.LANCZOS)",
 "left, top = (nw - W) // 2, (nh - PH) // 2",
 "photo = photo.crop((left, top, left + W, top + PH))",
 "washed = Image.blend(Image.new('RGB', (W, PH), '#FFFFFF'), photo, 0.4)",
 "canvas.paste(washed, (0, 0))",
 "draw = ImageDraw.Draw(canvas)",
 "draw.polygon([(0, 420), (1280, 280), (1280, 720), (0, 720)], fill='#' + secondary)",
 "draw.polygon([(0, 520), (900, 720), (0, 720)], fill='#' + primary)",
 "draw.polygon([(780, 720), (1280, 420), (1280, 720)], fill='#FFFFFF')",
 "canvas.save(dst, 'JPEG', quality=85, optimize=True)",
 ].join("; ");
 const r = spawnSync("python", ["-c", py, photoPath, out, primary, secondary], {
 encoding: "utf8",
 windowsHide: true,
 });
 if (r.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) return out;
 return null;
}

function contentPages(outline) {
 const pages = outline.pages;
 if (!Array.isArray(pages)) return [];
 return pages.filter((p) => p && typeof p === "object");
}

function clipLine(text, limit = 48) {
 const t = String(text || "")
 .replace(/\s+/g, "")
 .replace(/^要点[：:]/, "")
 .replace(/…/g, "")
 .replace(/\.\.\./g, "");
 if (!t) return "说明";
 if (t.length <= limit) return t;
 const chunk = t.slice(0, limit);
 for (const sep of ["。", "；", "，", "、"]) {
 const idx = chunk.lastIndexOf(sep);
 if (idx >= 18) return chunk.slice(0, idx);
 }
 return chunk;
}

function sectionPoints(sec) {
 let pts = Array.isArray(sec.points)
 ? sec.points.map((p) => String(p).trim()).filter(Boolean)
 : [];
 if (!pts.length && Array.isArray(sec.cells)) {
 pts = sec.cells.map((c) => String(c).trim()).filter(Boolean);
 }
 if (!pts.length && sec.desc) {
 const d = String(sec.desc).trim();
 pts = d.includes("|")
 ? d.split("|").map((x) => x.trim()).filter(Boolean)
 : d.split(/[。；]/).map((x) => x.trim()).filter(Boolean);
 }
 return pts;
}

function deriveSectionTitle(sec, rawPts) {
 const explicit = String(sec.section_title || sec.title || "").trim();
 if (explicit && explicit !== "None" && explicit !== "null") {
 return clipLine(explicit, 14);
 }
 const seed = String(rawPts?.[0] || sec.desc || "").trim();
 const m = seed.match(/^(.{2,12}?)[：:]/);
 if (m) return clipLine(m[1], 14);
 return clipLine(seed, 10) || "栏目";
}

function pageCards(page) {
 const cards = [];
 const sections = Array.isArray(page.sections) ? page.sections : [];
 for (const sec of sections) {
 if (!sec || typeof sec !== "object") continue;
 const raw = sectionPoints(sec);
 // 空 title 时从首条要点/desc 提炼短题，避免三页全「栏目」+长句叠压
 const title = deriveSectionTitle(sec, raw);
 const lines = [];
 for (const p of raw) {
 // 
 // 快速写密：栏内说明可到约 48 字（仍短句；非 Soft 门）
 const clipped = clipLine(p, 48);
 if (clipped && !lines.includes(clipped)) lines.push(clipped);
 if (lines.length >= 4) break;
 }
 if (!lines.length) lines.push("按源材料可见能力归纳结论");
 const image = String(sec.img || "").trim() || null;
 cards.push({ title, body: lines.join("\n"), lines, image });
 }
 // 栏目过少时：把要点拆成独立卡，拉高密度与版式变化
 if (cards.length === 1 && cards[0].lines.length >= 3) {
 const only = cards[0];
 return only.lines.map((line, i) => ({
 title: i === 0 ? only.title : `要点 ${i + 1}`,
 body: line,
 lines: [line],
 }));
 }
 if (!cards.length && Array.isArray(page.points)) {
 page.points.forEach((p, i) => {
 const text = clipLine(p, 36);
 if (text) cards.push({ title: `要点 ${i + 1}`, body: text, lines: [text] });
 });
 }
 if (!cards.length) {
 cards.push({
 title: String(page.title || "内容").trim() || "内容",
 body: " ",
 lines: [" "],
 });
 }
 return cards;
}

function pageLead(page) {
 // 只认 lead/insight；禁止用栏目标题拼接（曾出现「净利；同业」残页脚）
 const raw = String(page.lead || page.insight || "").trim();
 if (raw) return clipLine(raw.replace(/\s+/g, ""), 48);
 return "";
}

function chaptersOf(outline) {
 const pages = contentPages(outline);
 const defs = outline.chapters;
 if (Array.isArray(defs) && defs.length) {
 return defs
 .filter((c) => c && typeof c === "object")
 .map((c, i) => {
 const tag = i + 1;
 const first = pages.find((p) => Number(p.chapter) === tag) || pages[i];
 const lead =
 String(c.lead || "").trim() ||
 clipLine(String(first?.lead || first?.insight || "").trim(), 28);
 return {
 title: String(c.title || `第 ${tag} 章`).trim(),
 lead,
 };
 });
 }
 return pages.map((p, i) => ({
 title: String(p.title || `第 ${i + 1} 页`).trim(),
 lead: clipLine(String(p.lead || p.insight || "").trim(), 28),
 }));
}

function latestDateLabel() {
 const now = new Date();
 return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
}

function addCover(pptx, outline, geom, font, skillRoot, projectRoot) {
 const slide = pptx.addSlide();
 const primary = geom.colors.primary;
 const C = brandColors(primary, geom.colors || {});
 const { width: W, height: H } = canvasOf(geom);
 const sy = syOf(geom);
 const centered = geom.id === "tech";
 const coverRel = geom.assets.cover || geom.assets.content_bg;
 const coverRaw = resolveAsset(skillRoot, projectRoot, coverRel);
 const cover = liteRasterForEmbed(coverRaw, projectRoot);
 if (cover) addCanvasBg(slide, cover, geom, { opacity: 1, assetH: LEGACY_H });
 else {
 slide.addShape(pptx.ShapeType.rect, {
 x: 0,
 y: 0,
 w: inch(W),
 h: inch(H),
 fill: { color: C.primary },
 line: { color: C.primary },
 });
 }
 const meta = outline.meta && typeof outline.meta === "object" ? outline.meta : {};
 let title = String(outline.title || meta.title || "").trim();
 if (!title) {
 const first = contentPages(outline)[0];
 title = first ? String(first.title || "").trim() : "未命名演示";
 }
 const subtitle = String(meta.subtitle || outline.subtitle || "").trim();
 const presenterRaw = String(meta.presenter || meta.author || meta.speaker || outline.speaker || "").trim();
 const presenterPlaceholders = new Set(["", "汇报人", "演讲人", "未知", "暂无", "-", "—", "–", "N/A", "n/a", "na", "None", "null"]);
 const presenter = presenterPlaceholders.has(presenterRaw) ? "" : presenterRaw;
 const date = latestDateLabel();
 const ink = String(geom.colors.text || C.text || "181818").replace(/^#/, "");
 const titleColor = ink;
 const align = centered ? "center" : "left";
 // tech 居中稿：整幅居中；非 tech 左对齐 48。无眉题/短横线/装饰圆。
 const copyX = centered ? 0 : 48;
 const copyW = centered ? W : 720;
 slide.addText(title, {
 x: inch(copyX),
 y: inch(200 * sy),
 w: inch(copyW),
 h: inch(120 * sy),
 fontSize: TYPE.cover,
 fontFace: COVER_FONT,
 color: titleColor,
 bold: true,
 align,
 margin: 0,
 valign: "top",
 });
 if (subtitle) {
 slide.addText(subtitle.slice(0, 48), {
 x: inch(copyX),
 y: inch(328 * sy),
 w: inch(copyW),
 h: inch(48),
 fontSize: TYPE.coverSub,
 fontFace: font,
 color: C.muted,
 align,
 margin: 0,
 });
 }
 // 日期胶囊：按中英混排墨迹估算宽度，避免日期溢出
 const pillText = [presenter ? `汇报人 ${presenter}` : "", date].filter(Boolean).join("  ·  ");
 const pillFontPx = 16;
 let pillTextW = 0;
 for (const ch of pillText) {
  pillTextW += /[^\x00-\xff]/.test(ch) ? pillFontPx : pillFontPx * 0.55;
 }
 const pillW = Math.min(720, Math.max(120, pillTextW + 56));
 const pillX = centered ? copyX + (copyW - pillW) / 2 : copyX;
 const pillY = 520 * sy;
 const pillH = 40;
 slide.addShape(pptx.ShapeType.roundRect, {
 x: inch(pillX),
 y: inch(pillY),
 w: inch(pillW),
 h: inch(pillH),
 fill: { color: C.accent },
 line: { color: C.accent },
 rectRadius: pillH / 2 / 96, // 半高圆角 → 胶囊
 });
 // 文本框与胶囊同框 + valign middle，保证日期/汇报人垂直居中
 slide.addText(pillText, {
 x: inch(pillX),
 y: inch(pillY),
 w: inch(pillW),
 h: inch(pillH),
 fontSize: 14,
 fontFace: font,
 color: C.white,
 bold: true,
 align: "center",
 valign: "middle",
 margin: [0, 0, 0, 0],
 });
 return slide;
}

function addEnd(pptx, geom, font, skillRoot, projectRoot, pageIndex, totalPages) {
 const slide = pptx.addSlide();
 const primary = geom.colors.primary;
 const C = brandColors(primary, geom.colors || {});
 const { width: W, height: H } = canvasOf(geom);
 const sy = syOf(geom);
 const centered = geom.id === "tech";
 const endRel = geom.assets.end || geom.assets.cover || geom.assets.content_bg;
 const endRaw = resolveAsset(skillRoot, projectRoot, endRel);
 const end = liteRasterForEmbed(endRaw, projectRoot);
 if (end) addCanvasBg(slide, end, geom, { opacity: 1, assetH: LEGACY_H });
 else {
 slide.addShape(pptx.ShapeType.rect, {
 x: 0,
 y: 0,
 w: inch(W),
 h: inch(H),
 fill: { color: C.primary },
 line: { color: C.primary },
 });
 }
 const ink = String(geom.colors.text || C.text || "181818").replace(/^#/, "");
 const align = centered ? "center" : "left";
 const copyX = centered ? 140 : 80;
 const copyW = centered ? 1000 : 720;
 slide.addText("结束语", {
 x: inch(copyX),
 y: inch(180 * sy),
 w: inch(copyW),
 h: inch(28),
 fontSize: 14,
 fontFace: font,
 color: C.primary,
 bold: true,
 align,
 margin: 0,
 });
 slide.addText("谢谢聆听！", {
 x: inch(copyX),
 y: inch(230 * sy),
 w: inch(copyW),
 h: inch(72 * sy),
 fontSize: TYPE.cover,
 fontFace: font,
 color: ink,
 bold: true,
 align,
 margin: 0,
 });
 slide.addShape(pptx.ShapeType.rect, {
 x: inch(centered ? (W - 72) / 2 : copyX),
 y: inch(320 * sy),
 w: inch(72),
 h: inch(4),
 fill: { color: C.primary },
 line: { color: C.primary },
 });
 const endDate = latestDateLabel();
 slide.addText(endDate, {
 x: inch(copyX),
 y: inch(360 * sy),
 w: inch(copyW),
 h: inch(32),
 fontSize: TYPE.coverSub,
 fontFace: font,
 color: C.muted,
 align,
 margin: 0,
 });
 slide.addText(
 `${String(pageIndex).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`,
 {
 x: inch(W - 48 - 176),
 y: inch(H - 42),
 w: inch(176),
 h: inch(24),
 fontSize: TYPE.footer,
 fontFace: font,
 color: C.muted,
 align: "right",
 margin: 0,
 },
 );
 return slide;
}

function addContents(pptx, outline, geom, font, pageIndex, totalPages, skillRoot, projectRoot) {
 const slide = pptx.addSlide();
 const meta = outline.meta && typeof outline.meta === "object" ? outline.meta : {};
 const deckTitle = String(outline.title || meta.title || "").trim();
 // 公众版目录：panel 实底（与内容页一致），不叠旧 toc.png
 void skillRoot;
 void projectRoot;
 paintFastContentsPage(slide, pptx, {
 chapters: chaptersOf(outline),
 deckTitle,
 font,
 pageIndex,
 totalPages,
 primary: geom.colors.primary,
 geom,
 skipFill: false,
 usePanel: true,
 });
 return slide;
}

function denserRecipe(name) {
 // 不再把 Soft 压到 10px 级间距——那会与规格 样例「框内挤、页外空」同病。
 // 铺满靠构件（底总结条 / 现在-未来双栏 / 侧栏成果）与字号，不靠挤行距。
 return recipeOf(name);
}

/**
 * 页型→版式：优先 outline.page_motif，其次内容启发式。
 * 色板不参与决策（始终按六模板 primary 派生）。
 * 快速「变版式」：Agent 写时自觉换；引擎可静默避开相邻同版（禁止组装脚本改写大纲）。
 */
function pickLayoutMode(page, briefMode, index, prevMode, rotate, used) {
 const motif = String(page.page_motif || page.page_type || "").toLowerCase();
 const cards = pageCards(page);
 const n = cards.length;
 const imgCount = Array.isArray(page.images) ? page.images.length : 0;
 const hasImg = Boolean(imgCount || cards.some((c) => c.image));
 const blob = [page.title, page.lead, ...cards.map((c) => c.title)].join("");

 // 图文特写需要 ≥2 图；单图优先主视觉图/左文右图
 // process/icon_grid ≥4 → 四列竖卡；矩阵/KPI/纵时间线一对一
 const MOTIF_MAP = {
 statement: "陈述底条",
 emphasize: "演进步骤",
 compare: "对比栏",
 process: n >= 4 ? "四列竖卡" : n === 3 ? "横向流程" : "演进步骤",
 icon_grid: n >= 4 ? "四列竖卡" : "图标加文字",
 photo: imgCount >= 2 ? "图文特写" : hasImg ? "主视觉图" : "陈述底条",
 v_steps: "纵向时间线",
 table_wide: "数据表格",
 table: "数据表格",
 kpi: "大号数字",
 matrix: "矩阵网格",
 system: "系统图",
 architecture: "系统图",
 };

 let mode = MOTIF_MAP[motif] || null;
 if (!mode) {
 if (/底座|打通|多端|架构|统一入口|知识服务|资产层/.test(blob) && n >= 2) mode = "系统图";
 else if (/短期|中期|长期|对照|计划/.test(blob) && n >= 3) mode = "横向流程";
 else if (/闭环|沉淀|识别|回流|协作过程/.test(blob) && n >= 3) mode = "左墨右卡";
 else if (/主张|宣言|一句话|核心观点|先治理/.test(blob)) mode = "陈述底条";
 else if (/占比|比例|增速|营收|指标|KPI/.test(blob) && n >= 2) {
 // 多栏带数 → 横条图；否则 KPI 塔
 mode = n >= 3 ? "横条图" : "大号数字";
 } else if (/痛点|缺口|问题|挑战|建议/.test(blob)) mode = "痛点墙";
 else if (/对比|对照|全球|中国/.test(blob)) mode = "对比栏";
 else if (/步骤|路径|演进|阶段|三阶段/.test(blob)) mode = n >= 3 ? "横向流程" : "演进步骤";
 else if (/时间|里程碑|节点/.test(blob)) mode = "纵向时间线";
 else if (hasImg && n <= 2) mode = "主视觉图";
 else if (hasImg && n <= 3) mode = "左文右图";
 else if (n >= 4) mode = "四列竖卡";
 else if (n === 3) mode = "左墨右卡";
 else mode = "对比栏";
 }

 if (mode === "图文特写" && imgCount < 2) {
 mode = hasImg ? "主视觉图" : "陈述底条";
 }
 if (mode === "主视觉图" && !hasImg) {
 mode = "陈述底条";
 }
 // 对比栏 + 仅 1 张材料图：改主视觉/左文右图
 if (mode === "对比栏" && imgCount === 1) {
 mode = "主视觉图";
 }
 // 已挂材料图但 motif 落在纯字抽屉（流程/时间线/陈述…）→ 改吃图版式，避免 images:0
 // 磐舟实证：process/v_steps/statement 全页有 images[] 但抽屉不 addImage
 const TEXT_ONLY_NO_IMG = new Set([
 "陈述底条",
 "横向流程",
 "纵向时间线",
 "演进步骤",
 "开列清单",
 "大号数字",
 "图标加文字",
 "四列竖卡",
 "矩阵网格",
 "痛点墙",
 "清单侧栏",
 "系统图",
 ]);
 if (hasImg && TEXT_ONLY_NO_IMG.has(mode)) {
 mode = n >= 2 ? "左文右图" : "主视觉图";
 }
 if ((mode === "三重收益" || mode === "图标加文字" || mode === "左墨右卡") && n >= 4) {
 mode = "四列竖卡";
 }
 if (mode === "四列竖卡" && n < 3) {
 mode = n <= 2 ? "对比栏" : "左墨右卡";
 }
 if (mode === "左墨右卡" && n < 2) {
 mode = "陈述底条";
 }
 if (mode === "横条图" && n < 2) {
 mode = "大号数字";
 }
 if (mode === "系统图" && n < 2) {
 mode = "陈述底条";
 }
 if (mode === "矩阵网格" && n < 2) {
 mode = "对比栏";
 }
 if (mode === "大号数字" && n < 2) {
 mode = n === 1 && hasImg ? "主视觉图" : "陈述底条";
 }
 if (mode === "纵向时间线" && n < 2) {
 mode = "清单侧栏";
 }
 // 三重收益整本只用一次；再遇按栏目数改路由——禁止改对比栏（只吃 2 栏会丢第 3 节）
 if (mode === "三重收益" && used && used.has("三重收益")) {
 mode = n >= 4 ? "四列竖卡" : n === 3 ? "左墨右卡" : "开列清单";
 }
 if (mode === "左墨右卡" && used && used.has("左墨右卡")) {
 mode = n >= 4 ? "四列竖卡" : n === 3 ? "横向流程" : "陈述底条";
 }
 if (mode === "系统图" && used && used.has("系统图")) {
 mode = n >= 4 ? "四列竖卡" : n === 3 ? "左墨右卡" : "陈述底条";
 }
 if (mode === "左文右图" && used && used.has("左文右图") && !hasImg) {
 mode = n >= 4 ? "四列竖卡" : n >= 3 ? "痛点墙" : "对比栏";
 }
 // 痛点墙已用且栏目≤3：改清单/开列；≥4 栏改四列或矩阵保点不丢
 if (mode === "痛点墙" && used && used.has("痛点墙")) {
 if (n <= 2) mode = "对比栏";
 else if (n === 3) mode = "开列清单";
 else mode = used.has("四列竖卡") ? "矩阵网格" : "四列竖卡";
 }
 // Hard：对比栏只吃 2 栏；n≥3 禁止落对比栏（会静默丢节）
 if (mode === "对比栏" && n >= 3) {
 mode = n === 3 ? "左墨右卡" : "四列竖卡";
 if (mode === "左墨右卡" && used && used.has("左墨右卡")) {
 mode = "横向流程";
 }
 }
 // Hard：≤2 栏禁止痛点墙半高悬空
 if (mode === "痛点墙" && n <= 2) {
 mode = "对比栏";
 }
 // Hard：有 table_data / table_wide 必须落数据表格
 const hasTable =
 (Array.isArray(page.table_data) && page.table_data.length > 0) ||
 motif === "table_wide" ||
 motif === "table";
 if (hasTable) {
 mode = "数据表格";
 }

 const pool = Array.isArray(rotate) && rotate.length
 ? rotate
 : [
 "演进步骤",
 "对比栏",
 "三重收益",
 "痛点墙",
 "清单侧栏",
 "图文特写",
 "左文右图",
 "数据表格",
 "大号数字",
 "四列竖卡",
 "纵向时间线",
 "矩阵网格",
 "横向流程",
 "开列清单",
 "图标加文字",
 "文本要点",
 "陈述底条",
 "横条图",
 "左墨右卡",
 "主视觉图",
 "系统图",
 ];
 // 引擎静默改版：相邻内容页版式不得相同（表/已锁定图文页例外）
 if (
 mode === prevMode &&
 !(hasImg && (mode === "左文右图" || mode === "主视觉图")) &&
 !(hasTable && mode === "数据表格")
 ) {
 const next =
 pool.find((m) => {
 if (m === prevMode) return false;
 if (used && used.has(m) && (m === "三重收益" || m === "四列竖卡" || m === "左墨右卡" || m === "系统图")) return false;
 if (m === "对比栏" && n >= 3) return false;
 if (m === "痛点墙" && n <= 2) return false;
 if (m === "四列竖卡" && n < 3) return false;
 if (m === "左墨右卡" && n < 2) return false;
 if (m === "系统图" && n < 2) return false;
 if (m === "横条图" && n < 2) return false;
 if (m === "矩阵网格" && n < 2) return false;
 if (m === "大号数字" && n < 2) return false;
 if (m === "纵向时间线" && n < 2) return false;
 if (m === "左文右图" && !hasImg) return false;
 if (m === "主视觉图" && !hasImg) return false;
 if (m === "数据表格" && !hasTable) return false;
 return true;
 }) ||
 pool.find((m) => m !== prevMode && !(m === "对比栏" && n >= 3));
 if (next) mode = next;
 }
 void index;
 void briefMode;
 return mode;
}

function chapterTagOf(page, outline) {
 const ch = Number(page.chapter) || 0;
 const chapters = Array.isArray(outline.chapters) ? outline.chapters : [];
 const title = chapters[ch - 1]?.title;
 if (title) return `${String(ch).padStart(2, "0")} · ${title}`;
 return pageLead(page);
}

function addContent(pptx, page, brief, geom, recipeName, font, pageIndex, totalPages, outline, projectRoot) {
 const slide = pptx.addSlide();
 const lead = pageLead(page);
 const primary = geom.colors.primary;
 // 仅当主题声明 content_bg 才铺图；勿回退到 cover（封面摄影图不当内容底）
 const contentBgRaw = resolveAsset(SKILL, projectRoot, geom.assets.content_bg);
 const contentBg = liteRasterForEmbed(contentBgRaw, projectRoot);
 paintFastContentChrome(slide, pptx, {
 title: page.title || brief.title || "内容",
 lead,
 chapterTag: chapterTagOf(page, outline),
 pageIndex,
 totalPages,
 font,
 primary,
 contentBg,
 geom,
 });
 const resolveImage = (rel) => {
 if (!rel) return null;
 return resolveAsset(SKILL, projectRoot, rel);
 };
 const ctx = {
 primary,
 palette: geom.colors || {},
 recipe: denserRecipe(recipeName),
 font,
 shapes: pptx.ShapeType,
 resolveImage,
 pageImages: Array.isArray(page.images) ? page.images : [],
 pageLead: lead,
 pageTitle: String(page.title || "").trim(),
 tableHeaders: Array.isArray(page.table_headers) ? page.table_headers : null,
 };
 const slot = slotFromGeom(geom);
 let mode = brief.layout_mode || "对比栏";
 const cards = pageCards(page);
 // 表格页：有 table_data 强制数据表格（与选模锁一致）
 if (Array.isArray(page.table_data) && page.table_data.length) {
 mode = "数据表格";
 const tableCards = page.table_data.map((row) => ({
 title: String(row[0] || ""),
 lines: [String(row[1] || ""), String(row[2] || "")],
 body: "",
 image: null,
 }));
 drawLayout(slide, mode, slot, tableCards, ctx);
 } else {
 drawLayout(slide, mode, slot, cards, ctx);
 }
 return slide;
}

async function main() {
 const argv = process.argv.slice(2);
 const project = argValue(argv, "--project");
 const template = argValue(argv, "--template");
 const out = argValue(argv, "--out");
 const font = argValue(argv, "--font", "Microsoft YaHei");
 if (!project || !template || !out) {
 console.error(
 "用法: node pptxgen_fast_deck.mjs --project <dir> --template <id> --out <pptx>",
 );
 process.exit(2);
 }
 const projectRoot = path.resolve(project);
 const geomAll = readJson(path.join(SKILL, "themes", "shell_geometry.json"));
 const geom = geomAll.templates[template];
 if (!geom) {
 console.error(`ERROR: 未知模板 ${template}`);
 process.exit(2);
 }
 const outline = readJson(path.join(projectRoot, "outline.json"));
 const pages = contentPages(outline);
 const recipeName = outline.style_recipe || "Soft";

 const { width: canvasW, height: canvasH } = canvasOf(geom);
 const pptx = new PptxGenJS();
 // 与 themes / SPEC 对齐：默认 1280×720 → 13.33333×7.5 in @96dpi
 const layoutName = `AIPPT_${canvasW}x${canvasH}`;
 pptx.defineLayout({
 name: layoutName,
 width: canvasW / 96,
 height: canvasH / 96,
 });
 pptx.layout = layoutName;
 pptx.author = "MobileWork ai-ppt-generation";

 const chapters = chaptersOf(outline);
 const hasToc = chapters.length > 0;
 const totalPages = 1 + (hasToc ? 1 : 0) + pages.length + 1;

 let pageIndex = 1;
 addCover(pptx, outline, geom, font, SKILL, projectRoot);
 pageIndex += 1;

 // 整本只出一页「目 录 / CONTENTS」，禁止每章 lit_toc / 章节扉页
 if (hasToc) {
 addContents(pptx, outline, geom, font, pageIndex, totalPages, SKILL, projectRoot);
 pageIndex += 1;
 }

 // 只列真抽屉名（解 alias 后）；轮换时相邻页不得撞同名
 const MODE_ROTATE = [
 "左文右图",
 "演进步骤",
 "对比栏",
 "三重收益",
 "痛点墙",
 "图文特写",
 "清单侧栏",
 "数据表格",
 "大号数字",
 "四列竖卡",
 "纵向时间线",
 "矩阵网格",
 "横向流程",
 "开列清单",
 "图标加文字",
 "文本要点",
 "陈述底条",
 "横条图",
 "左墨右卡",
 "主视觉图",
 "系统图",
 ];
 let prevMode = "";
 const usedModes = new Set();
 for (let i = 0; i < pages.length; i++) {
 const page = pages[i];
 const briefPath = path.join(projectRoot, "layout", `page_${i + 1}.json`);
 let brief = fs.existsSync(briefPath)
 ? readJson(briefPath)
 : { layout_mode: MODE_ROTATE[i % MODE_ROTATE.length] };
 let mode = pickLayoutMode(
 page,
 brief.layout_mode,
 i,
 prevMode,
 MODE_ROTATE,
 usedModes,
 );
 brief = { ...brief, layout_mode: mode };
 prevMode = mode;
 usedModes.add(mode);

 addContent(
 pptx,
 page,
 brief,
 geom,
 recipeName,
 font,
 pageIndex,
 totalPages,
 outline,
 projectRoot,
 );
 pageIndex += 1;
 }

 addEnd(pptx, geom, font, SKILL, projectRoot, pageIndex, totalPages);

 const outPath = path.resolve(out);
 fs.mkdirSync(path.dirname(outPath), { recursive: true });
 await pptx.writeFile({ fileName: outPath });
 const order = {
 engine: "pptxgen",
 chrome: "slim",
 template,
 recipe: recipeName,
 pages: pageIndex,
 out: outPath,
 };
 const tempDir = path.join(projectRoot, ".temp");
 fs.mkdirSync(tempDir, { recursive: true });
 fs.writeFileSync(
 path.join(tempDir, "pptxgen_fast.json"),
 JSON.stringify(order, null, 2),
 "utf8",
 );
 console.log(`OK: ${outPath}`);
}

main().catch((err) => {
 console.error(err);
 process.exit(1);
});
