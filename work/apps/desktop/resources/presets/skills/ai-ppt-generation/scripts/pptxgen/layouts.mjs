/**
 * 快速档版式库：统一构件；颜色来自 ctx.primary（六模板）。
 * 行高 1.6 / 四级阴影 / 图标双轨（浅卡线性座 · 实心卡 on-solid）。
 * 配图默认 contain（禁止压扁图表）；单图对比页改走左文右图。
 */
import fs from "node:fs";
import {
 TYPE,
 LH,
 brandColors,
 cardShadow,
 shadowOf,
 bodyTextOpts,
} from "./recipes.mjs";

const PX = 1 / 96;
export function inch(px) {
 return px * PX;
}

/** 读 PNG/JPEG 像素尺寸；失败返回 null（回退拉伸填框） */
function readRasterSize(absPath) {
 try {
 const buf = fs.readFileSync(absPath);
 if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
 return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
 }
 if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
 let i = 2;
 while (i + 9 < buf.length) {
 if (buf[i] !== 0xff) break;
 const marker = buf[i + 1];
 const len = buf.readUInt16BE(i + 2);
 // SOF0/1/2
 if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
 return {
 height: buf.readUInt16BE(i + 5),
 width: buf.readUInt16BE(i + 7),
 };
 }
 i += 2 + len;
 }
 }
 } catch {
 /* ignore */
 }
 return null;
}

/**
 * 在 max 盒内按源图比例算「井」尺寸（质量档：Well == image，无 letterbox 灰边）。
 * 返回井相对 max 盒左上的偏移与宽高。
 */
function fitPhotoWell(maxW, maxH, abs, { defaultRatio = 16 / 9 } = {}) {
 const nat = abs ? readRasterSize(abs) : null;
 let r = defaultRatio;
 if (nat && nat.width > 0 && nat.height > 0) {
 r = nat.width / nat.height;
 }
 r = Math.max(0.32, Math.min(2.6, r));
 const mw = Math.max(48, maxW);
 const mh = Math.max(48, maxH);
 let dw;
 let dh;
 if (mw / mh > r) {
 dh = mh;
 dw = Math.round(dh * r);
 } else {
 dw = mw;
 dh = Math.round(dw / r);
 }
 return {
 w: Math.min(dw, mw),
 h: Math.min(dh, mh),
 x: Math.round((mw - Math.min(dw, mw)) / 2),
 y: Math.round((mh - Math.min(dh, mh)) / 2),
 };
}

/**
 * 在 box 内贴图。
 * mode "well"（默认）：井缩到图比例，框=图，无灰边 letterbox（/质量档）。
 * mode "contain"：旧行为，图缩进固定框内居中/顶对齐。
 */
function addImg(slide, abs, x, y, w, h, { align = "center", mode = "well", frameShape = null, frameFill = null } = {}) {
 if (!abs) return false;
 if (mode === "well") {
 const well = fitPhotoWell(w, h, abs);
 const dx = x + well.x;
 const dy = y + well.y;
 if (frameShape && frameFill) {
 slide.addShape(frameShape, {
 x: inch(dx),
 y: inch(dy),
 w: inch(well.w),
 h: inch(well.h),
 fill: { color: frameFill },
 line: { color: frameFill },
 rectRadius: 0.08,
 });
 }
 slide.addImage({
 path: abs,
 x: inch(dx),
 y: inch(dy),
 w: inch(well.w),
 h: inch(well.h),
 });
 return true;
 }
 const nat = readRasterSize(abs);
 let dx = x;
 let dy = y;
 let dw = w;
 let dh = h;
 if (nat && nat.width > 0 && nat.height > 0) {
 const scale = Math.min(w / nat.width, h / nat.height);
 dw = Math.max(1, Math.round(nat.width * scale));
 dh = Math.max(1, Math.round(nat.height * scale));
 dx = x + Math.round((w - dw) / 2);
 dy = align === "top" ? y : y + Math.round((h - dh) / 2);
 }
 slide.addImage({ path: abs, x: inch(dx), y: inch(dy), w: inch(dw), h: inch(dh) });
 return true;
}

function C(ctx) {
 return brandColors(ctx?.primary, ctx?.palette || {});
}

function asCards(items) {
 return (items || []).map((it, i) => {
 const lines = Array.isArray(it.lines)
 ? it.lines.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
 : String(it.body || "")
 .split(/\n+/)
 .map((t) => t.trim())
 .filter(Boolean)
 .slice(0, 4);
 return {
 title: String(it.title || "").trim() || `item ${i + 1}`,
 body: lines.join("\n") || " ",
 lines: lines.length ? lines : [" "],
 image: it.image || null,
 };
 });
}

function resolveImg(ctx, rel) {
 if (!rel || !ctx.resolveImage) return null;
 return ctx.resolveImage(rel);
}

/** 估算一行正文约占像素高（pt×96/72 × 行距） */
function bodyLinePx(fontPt = TYPE.body, lh = LH.body) {
 return Math.ceil(fontPt * (96 / 72) * lh);
}

/** 卡内可容纳的要点条数（按行高估算，防溢出遮挡） */
function maxFitLines(bodyH, fontPt = TYPE.body, lh = LH.body) {
 return Math.max(1, Math.min(4, Math.floor(bodyH / bodyLinePx(fontPt, lh))));
}

/** 过长要点软截；默认不加省略号。 */
function clipPoint(text, maxChars = 32, { ellipsis = false } = {}) {
 const t = String(text || "").replace(/^\u2022\s*/, "").trim();
 if (t.length <= maxChars) return t;
 if (!ellipsis) return t.slice(0, maxChars);
 return `${t.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** 按栏宽估算单行可容纳汉字数（防折行溢出遮挡） */
function maxCharsForWidth(textW, fontPt = TYPE.body) {
 const charW = fontPt * (96 / 72) * 0.92;
 return Math.max(14, Math.floor(textW / charW) - 1);
}

/**
 * 卡内要点落位：允许换行，完整显示短句（大纲侧已 ≤28 字）。
 * 快速档：wrap 开启、正文不加 …；行数仍受高度约束。
 */
function paintFitBullets(
 slide,
 ctx,
 lines,
 { x, y, w, h, color, fontSize = TYPE.body, bullet = false, maxLines = 4 },
) {
 const col = color || C(ctx).muted;
 // 预留约 1.6 行高，短句可折一行仍不被裁成省略号
 const minRow = Math.ceil(bodyLinePx(fontSize, 1) * 1.55) + 2;
 const fitByH = Math.max(1, Math.floor(h / minRow));
 const shown = (lines || []).slice(0, Math.min(maxLines, fitByH));
 if (!shown.length) return;
 const rowH = h / shown.length;
 shown.forEach((line, li) => {
 slide.addText(bullet ? `\u2022 ${line}` : line, {
 x: inch(x),
 y: inch(y + li * rowH),
 w: inch(w),
 h: inch(Math.max(minRow, rowH - 2)),
 fontSize,
 color: col,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 wrap: true,
 lineSpacingMultiple: 1.15,
 });
 });
}

/**
 * 图标双轨座（对应 `.icon-seat` / `--on-solid`）：
 * - 浅卡：mist 圆角座 + 主色描边环（线性轨）+ 主色字
 * - 实心卡：白座 + 主色环/主色字（禁止白字白底，否则右栏序号「看不见」）
 */
function iconSeat(slide, ctx, x, y, glyph, { onSolid = false, size = 44 } = {}) {
 const S = ctx.shapes;
 const col = C(ctx);
 const seatFill = onSolid ? col.white : col.cardBg;
 const ring = col.primary;
 const ink = col.primary;
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(size),
 h: inch(size),
 fill: { color: seatFill },
 line: { color: onSolid ? col.white : col.border, pt: onSolid ? 0 : 0.75 },
 rectRadius: 0.1,
 shadow: shadowOf(col.primary, "sm"),
 });
 // 线性描边环（无 SVG：座底同色填充 + 描边，近似 stroke 图标轨）
 const pad = Math.round(size * 0.22);
 slide.addShape(S.ellipse, {
 x: inch(x + pad),
 y: inch(y + pad),
 w: inch(size - pad * 2),
 h: inch(size - pad * 2),
 fill: { color: seatFill },
 line: { color: ring, pt: 1.75 },
 });
 slide.addText(String(glyph), {
 x: inch(x),
 y: inch(y),
 w: inch(size),
 h: inch(size),
 fontSize: Math.max(11, Math.round(size * 0.32)),
 bold: true,
 color: ink,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
}

/** 序号座：默认浅卡线性轨；实心卡传 onSolid */
function numDot(slide, ctx, x, y, n, _fill, size = 41, onSolid = false) {
 iconSeat(slide, ctx, x, y, n, { onSolid, size });
}

/** 卡题下主色短划 */
function titleAccentBar(slide, ctx, x, y, { solid = false, w = 36 } = {}) {
 const S = ctx.shapes;
 const col = C(ctx);
 const fill = solid ? col.white : col.primary;
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(4),
 fill: { color: fill },
 line: { color: fill },
 });
}

/**
 * 卡底弱 chip：单行全文优先；框宽随字数在 maxW 内自适应，放不下再末尾 …
 */
function cardFootChip(slide, ctx, x, y, maxW, h, text, { solid = false } = {}) {
 const S = ctx.shapes;
 const col = C(ctx);
 let label = String(text || "")
 .replace(/\s+/g, "")
 .trim();
 if (!label) return;
 const fontPt = TYPE.caption;
 const padX = 20;
 // 中文约 1em 宽（px）
 const charPx = fontPt * (96 / 72);
 const avail = Math.max(80, Number(maxW) || 80);
 const fitChars = Math.max(4, Math.floor((avail - padX) / charPx));
 if (label.length > fitChars) {
 label = `${label.slice(0, Math.max(1, fitChars - 1))}…`;
 }
 const boxW = Math.min(avail, Math.max(100, Math.ceil(label.length * charPx + padX)));
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(boxW),
 h: inch(h),
 fill: { color: solid ? mixChipOnSolid(col) : col.cardBg2 },
 line: { color: solid ? mixChipOnSolid(col) : col.border, pt: solid ? 0 : 0.5 },
 rectRadius: 0.08,
 });
 slide.addText(label, {
 x: inch(x + 10),
 y: inch(y),
 w: inch(boxW - 20),
 h: inch(h),
 fontSize: fontPt,
 color: solid ? col.white : col.muted,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 wrap: false,
 });
}

function mixChipOnSolid(col) {
 // 实心卡上用略浅一档主色作 chip 底（无额外依赖）
 return col.light || col.accent;
}

function bulletText(lines, max = 4) {
 return lines.slice(0, max).map((t) => ({
 text: `\u2022 ${t}`,
 options: {
 breakLine: true,
 paraSpaceAfter: 6,
 lineSpacingMultiple: LH.body,
 },
 }));
}

/** 从要点抽 KPI：优先带单位的规模/%；跳过「2022年」这类年份。
 * 保留 source=原句全文，展示时大号数字 + 完整短句并存。
 */
function firstKpi(lines) {
 const unitRe =
 /(\d+(?:\.\d+)?)\s*(%|亿元|万人|万|亿|倍|个|项|家|CAGR)/i;
 for (const raw of lines || []) {
 const t = String(raw || "").trim();
 if (!t) continue;
 const withUnit = t.match(unitRe);
 if (withUnit) {
 return {
 num: withUnit[1] + withUnit[2],
 source: t,
 label: t,
 };
 }
 }
 for (const raw of lines || []) {
 const t = String(raw || "").trim();
 if (!t) continue;
 // 纯年份（19xx/20xx + 年）不当 KPI
 if (/^(?:19|20)\d{2}\s*年/.test(t)) continue;
 const m = t.match(/(\d+(?:\.\d+)?)/);
 if (!m) continue;
 if (/^(?:19|20)\d{2}$/.test(m[1]) && /年/.test(t)) continue;
 return { num: m[1], source: t, label: t };
 }
 return null;
}

/** 无源图时用 KPI/要点色块填槽，禁止留下空灰图框 */
function paintStatSeat(slide, ctx, x, y, w, h, lines, solid) {
 const col = C(ctx);
 const S = ctx.shapes;
 const kpi = firstKpi(lines);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(h),
 fill: { color: solid ? col.deep : col.cardBg },
 line: { color: solid ? col.deep : col.border, pt: 1 },
 rectRadius: 0.08,
 });
 if (kpi) {
 slide.addText(kpi.num, {
 x: inch(x + 16),
 y: inch(y + Math.max(12, h * 0.18)),
 w: inch(w - 32),
 h: inch(Math.min(72, h * 0.4)),
 fontSize: TYPE.kpi,
 bold: true,
 color: solid ? col.white : col.primary,
 fontFace: ctx.font,
 margin: 0,
 align: "center",
 });
 slide.addText(String(kpi.source || kpi.label || ""), {
 x: inch(x + 16),
 y: inch(y + h * 0.58),
 w: inch(w - 32),
 h: inch(Math.min(56, h * 0.34)),
 fontSize: TYPE.caption,
 color: solid ? col.bodyOnSolid : col.muted,
 fontFace: ctx.font,
 margin: 0,
 align: "center",
 wrap: true,
 lineSpacingMultiple: 1.1,
 });
 } else {
 slide.addText(bulletText((lines || []).slice(0, 3), 3), {
 x: inch(x + 18),
 y: inch(y + 18),
 w: inch(w - 36),
 h: inch(h - 36),
 fontSize: TYPE.body,
 color: solid ? col.bodyOnSolid : col.muted,
 fontFace: ctx.font,
 ...bodyTextOpts({ valign: "middle" }),
 });
 }
}

function conclBar(slide, ctx, x, y, w, h, text, fill) {
 const S = ctx.shapes;
 const col = C(ctx);
 const bg = fill || col.primary;
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(h),
 fill: { color: bg },
 line: { color: bg },
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(9),
 h: inch(h),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 // 底条通栏单行：按框宽估字数，超长末尾 …（与 cardFootChip 同一策略）
 const fontPt = TYPE.concl;
 const charPx = fontPt * (96 / 72);
 const textW = Math.max(40, w - 40);
 const fitChars = Math.max(8, Math.floor(textW / charPx));
 let label = String(text || "").trim() || " ";
 if (label.length > fitChars) {
 label = `${label.slice(0, Math.max(1, fitChars - 1))}…`;
 }
 slide.addText(label, {
 x: inch(x + 28),
 y: inch(y),
 w: inch(textW),
 h: inch(h),
 fontSize: fontPt,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 wrap: false,
 });
}

/** Left text + right image: 图 contain；底总结条通栏；卡内按高度裁条数防溢出 */
export function layoutMediaSplit(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 3);
 if (cards.length < 1) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const gap = 10;
 const conclH = 52;
 const usable = slot.height - conclH - gap;
 // 左约 56% 文、右约 42% 图（通栏底条）
 const leftW = Math.round(slot.width * 0.56);
 const rightGap = 20;
 const ix = slot.left + leftW + rightGap;
 const iw = slot.left + slot.width - ix;
 const imgPath =
 resolveImg(ctx, ctx.pageImages?.[0]) || resolveImg(ctx, cards[0]?.image);
 const blockH = (usable - gap * (cards.length - 1)) / cards.length;
 const dense = cards.length >= 3 || blockH < 200;
 const bodyPt = dense ? Math.min(TYPE.body, 14) : TYPE.body;
 const bodyLh = dense ? LH.tight : LH.body;
 const titleH = 26;
 const padTop = 8;

 cards.forEach((c, i) => {
 const y = slot.top + i * (blockH + gap);
 const first = i === 0;
 slide.addShape(first ? S.roundRect : S.rect, {
 x: inch(slot.left),
 y: inch(y),
 w: inch(leftW),
 h: inch(blockH),
 fill: { color: first ? col.cardBg : col.white },
 line: first ? { color: col.cardBg } : { color: col.border, pt: 1 },
 rectRadius: first ? 0.08 : 0,
 });
 if (!first) numDot(slide, ctx, slot.left + 12, y + 10, i, col.accent, 30);
 const tx = first ? slot.left + 16 : slot.left + 52;
 const textW = leftW - (tx - slot.left) - 12;
 slide.addText(c.title, {
 x: inch(tx),
 y: inch(y + padTop),
 w: inch(textW),
 h: inch(titleH),
 fontSize: dense ? Math.min(TYPE.cardTitle, 16) : TYPE.cardTitle,
 bold: true,
 color: first ? col.primary : col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 titleAccentBar(slide, ctx, tx, y + padTop + titleH + 2, {
 solid: false,
 w: 32,
 });
 const bodyTop = y + padTop + titleH + 12;
 const bodyH = Math.max(24, y + blockH - bodyTop - 8);
 const fitN = maxFitLines(bodyH, bodyPt, bodyLh);
 const lines = (c.lines || []).slice(0, fitN);
 // 允许换行完整显示；行高不够则少画条
 const minRow = Math.ceil(bodyLinePx(bodyPt, bodyLh) * 1.35) + 2;
 const fitByH = Math.max(1, Math.floor(bodyH / minRow));
 const shown = lines.slice(0, Math.min(lines.length, fitByH));
 const rowH = bodyH / Math.max(shown.length, 1);
 shown.forEach((line, li) => {
 slide.addText(`\u2022 ${line}`, {
 x: inch(tx),
 y: inch(bodyTop + li * rowH),
 w: inch(textW),
 h: inch(Math.max(minRow, rowH - 2)),
 fontSize: bodyPt,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 wrap: true,
 lineSpacingMultiple: 1.15,
 });
 });
 });

 // 右侧：井=图比例（无大灰框 letterbox）；无图时才铺色块座
 const imgPad = 10;
 const maxW = iw - imgPad * 2;
 const maxH = usable - imgPad * 2;
 if (
 !addImg(slide, imgPath, ix + imgPad, slot.top + imgPad, maxW, maxH, {
 mode: "well",
 frameShape: S.roundRect,
 frameFill: col.cardBg,
 })
 ) {
 slide.addShape(S.roundRect, {
 x: inch(ix),
 y: inch(slot.top),
 w: inch(iw),
 h: inch(usable),
 fill: { color: col.cardBg },
 line: { color: col.cardBg },
 rectRadius: 0.08,
 });
 const allLines = cards.flatMap((c) => c.lines || []);
 paintStatSeat(slide, ctx, ix + imgPad, slot.top + imgPad, maxW, maxH, allLines, true);
 }
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + usable + gap,
 slot.width,
 conclH,
 String(ctx.pageLead || ""),
 );
}

/** Pain wall 2+N — ：顶条 + 卡题/说明 + 底总结条铺满 */
export function layoutPainWall(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 // ≥2 真栏时垫到 4，避免顶 2 底空
 const cards = padCards(items, 4, { minReal: 2 });
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const gap = 16;
 const sumH = 64;
 const areaH = slot.height - sumH - gap;
 const topN = cards.length <= 3 ? Math.min(2, cards.length) : 2;
 const topRow = cards.slice(0, topN);
 const botRow = cards.slice(topN);
 // 仅顶行（≤2 卡）时占满主区，禁止半高悬空留白（庭审双栏被误路由到痛点墙时的空页根因）
 const topH = botRow.length
 ? Math.floor(areaH * 0.48)
 : areaH;
 const botH = botRow.length ? areaH - gap - topH : 0;
 const topW = (slot.width - gap * Math.max(topRow.length - 1, 0)) / topRow.length;

 function paintCard(c, x, y, w, h, n) {
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(h),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(8),
 fill: { color: col.warn },
 line: { color: col.warn },
 });
 iconSeat(slide, ctx, x + 18, y + 22, n, { size: 40 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 90, TYPE.cardTitle)), {
 x: inch(x + 72),
 y: inch(y + 28),
 w: inch(w - 90),
 h: inch(32),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 wrap: false,
 lineSpacingMultiple: 1,
 });
 // 卡高允许时铺满要点；单行截断防 LH1.6 折行叠压
 const lines = (c.lines || []).slice(0, h > 360 ? 4 : h > 200 ? 3 : 2);
 const bodyTop = y + 88;
 const bodyH = h - 100;
 paintFitBullets(slide, ctx, lines, {
 x: x + 22,
 y: bodyTop,
 w: w - 44,
 h: bodyH,
 color: col.muted,
 });
 }

 topRow.forEach((c, i) =>
 paintCard(c, slot.left + i * (topW + gap), slot.top, topW, topH, i + 1),
 );
 if (botRow.length) {
 const botW = (slot.width - gap * (botRow.length - 1)) / botRow.length;
 botRow.forEach((c, i) =>
 paintCard(
 c,
 slot.left + i * (botW + gap),
 slot.top + topH + gap,
 botW,
 botH,
 topN + i + 1,
 ),
 );
 }

 const sumY = slot.top + areaH + gap;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(sumY),
 w: inch(slot.width),
 h: inch(sumH),
 fill: { color: col.warnBg },
 line: { color: col.warnBg },
 rectRadius: 0.06,
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(sumY),
 w: inch(9),
 h: inch(sumH),
 fill: { color: col.warn },
 line: { color: col.warn },
 });
 slide.addText(String(ctx.pageLead || "").trim().slice(0, 48) || "\u75db\u70b9\u5171\u540c\u6307\u5411\uff1a\u53ef\u7528\u4f46\u96be\u597d\u7528\u3001\u8010\u7528", {
 x: inch(slot.left + 28),
 y: inch(sumY),
 w: inch(slot.width - 48),
 h: inch(sumH),
 fontSize: TYPE.concl,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 });
}

/** Evolve: 3 sections -> 3 full STEPs (all lines); optional now/future from lead */
export function layoutEvolveSteps(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 3);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }

 // 现在 / 未来双栏（上）+ STEP 三卡（下）+ 箭头
 const nowFutH = 110;
 const nowW = Math.floor(slot.width * 0.38);
 const futW = slot.width - nowW - 56;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(nowW),
 h: inch(nowFutH),
 fill: { color: col.bgSecondary },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 });
 slide.addText("\u73b0\u5728", {
 x: inch(slot.left + 22),
 y: inch(slot.top + 14),
 w: inch(nowW - 40),
 h: inch(22),
 fontSize: TYPE.caption,
 bold: true,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(String(cards[0].title || "").slice(0, 18) || "\u77e5\u8bc6\u7ba1\u7406\u5de5\u5177", {
 x: inch(slot.left + 22),
 y: inch(slot.top + 40),
 w: inch(nowW - 40),
 h: inch(36),
 fontSize: TYPE.stepTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addShape(S.rightArrow, {
 x: inch(slot.left + nowW + 10),
 y: inch(slot.top + nowFutH / 2 - 14),
 w: inch(36),
 h: inch(28),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 slide.addShape(S.roundRect, {
 x: inch(slot.left + nowW + 56),
 y: inch(slot.top),
 w: inch(futW),
 h: inch(nowFutH),
 fill: { color: col.primary },
 line: { color: col.primary },
 rectRadius: 0.08,
 });
 slide.addText("\u672a\u6765", {
 x: inch(slot.left + nowW + 78),
 y: inch(slot.top + 14),
 w: inch(futW - 40),
 h: inch(22),
 fontSize: TYPE.caption,
 bold: true,
 color: col.lightBlue,
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(String(ctx.pageLead || cards[0].title).slice(0, 28), {
 x: inch(slot.left + nowW + 78),
 y: inch(slot.top + 42),
 w: inch(futW - 44),
 h: inch(52),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 margin: 0,
 });

 const top = slot.top + nowFutH + 18;
 const h = slot.height - nowFutH - 18;
 const gap = 20;
 const sw = (slot.width - gap * 2) / 3;
 const bars = [col.accent, col.primary, col.deep];
 cards.forEach((c, i) => {
 const x = slot.left + i * (sw + gap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(top),
 w: inch(sw),
 h: inch(h),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(top),
 w: inch(sw),
 h: inch(12),
 fill: { color: bars[i] },
 line: { color: bars[i] },
 });
 slide.addText(`STEP ${i + 1}`, {
 x: inch(x + 18),
 y: inch(top + 20),
 w: inch(sw - 36),
 h: inch(22),
 fontSize: TYPE.stepLabel,
 bold: true,
 color: bars[i],
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(sw - 36, TYPE.cardTitle)), {
 x: inch(x + 18),
 y: inch(top + 46),
 w: inch(sw - 36),
 h: inch(36),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 wrap: false,
 lineSpacingMultiple: 1,
 });
 // 要点铺满 STEP 卡；允许换行完整显示短句（不加 …）
 const lines = c.lines.slice(0, 4);
 const bodyTop = top + 90;
 const bodyH = h - 102;
 const minRow = Math.ceil(bodyLinePx(TYPE.body, 1) * 1.55) + 4;
 const fitByH = Math.max(1, Math.floor(bodyH / minRow));
 const shown = lines.slice(0, fitByH);
 const rowH = bodyH / Math.max(shown.length, 1);
 shown.forEach((line, li) => {
 const y = bodyTop + li * rowH;
 slide.addShape(S.ellipse, {
 x: inch(x + 18),
 y: inch(y + Math.max(4, (rowH - 10) / 2)),
 w: inch(10),
 h: inch(10),
 fill: { color: bars[i] },
 line: { color: bars[i] },
 });
 slide.addText(String(line || ""), {
 x: inch(x + 36),
 y: inch(y),
 w: inch(sw - 54),
 h: inch(Math.max(minRow, rowH - 2)),
 fontSize: TYPE.body,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 wrap: true,
 lineSpacingMultiple: 1.15,
 });
 });
 if (i < 2) {
 slide.addShape(S.rightArrow, {
 x: inch(x + sw + 2),
 y: inch(top + h / 2 - 14),
 w: inch(16),
 h: inch(28),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 }
 });
}

/** Action list + aside: 3 lines per row */
export function layoutActionsAside(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 5);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const leftW = 800;
 const gap = 8;
 const rowH = (slot.height - gap * (cards.length - 1)) / cards.length;

 cards.forEach((c, i) => {
 const y = slot.top + i * (rowH + gap);
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(y),
 w: inch(leftW),
 h: inch(rowH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(y),
 w: inch(48),
 h: inch(rowH),
 fill: { color: col.primary },
 line: { color: col.primary },
 });
 slide.addText(String(i + 1), {
 x: inch(slot.left),
 y: inch(y),
 w: inch(48),
 h: inch(rowH),
 fontSize: 18,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
 slide.addText(c.title, {
 x: inch(slot.left + 64),
 y: inch(y + Math.max(8, (rowH - 48) / 2)),
 w: inch(leftW - 80),
 h: inch(26),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 const desc = (c.lines[0] || "").replace(/^\u2022\s*/, "");
 slide.addText(desc || " ", {
 x: inch(slot.left + 64),
 y: inch(y + Math.max(8, (rowH - 48) / 2) + 28),
 w: inch(leftW - 80),
 h: inch(26),
 fontSize: TYPE.body,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 valign: "top",
 });
 });

 const rx = slot.left + leftW + 20;
 const rw = slot.width - leftW - 20;
 slide.addShape(S.roundRect, {
 x: inch(rx),
 y: inch(slot.top),
 w: inch(rw),
 h: inch(slot.height),
 fill: { color: col.successBg },
 line: { color: col.successBg },
 rectRadius: 0.1,
 });
 slide.addText("\u9636\u6bb5\u6027\u6210\u679c", {
 x: inch(rx + 18),
 y: inch(slot.top + 22),
 w: inch(rw - 36),
 h: inch(28),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.success,
 fontFace: ctx.font,
 margin: 0,
 });
 cards.slice(0, 3).forEach((c, i) => {
 const y = slot.top + 70 + i * 90;
 numDot(slide, ctx, rx + 18, y, "\u2713", col.success, 36);
 slide.addText(c.title.slice(0, 12), {
 x: inch(rx + 64),
 y: inch(y),
 w: inch(rw - 82),
 h: inch(36),
 fontSize: TYPE.body,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 });
 });
 slide.addText(String(ctx.pageLead || "").slice(0, 36) || " ", {
 x: inch(rx + 18),
 y: inch(slot.top + slot.height - 90),
 w: inch(rw - 36),
 h: inch(70),
 fontSize: TYPE.caption,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 });
}

export function layoutCompare(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 2);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const gap = 28;
 const w = (slot.width - gap) / 2;
 const conclH = 56;
 const cardH = slot.height - conclH - 12;
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 const solid = i === 1;
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: solid ? col.primary : col.cardBg },
 line: solid ? { color: col.primary } : { color: col.border, pt: 1 },
 rectRadius: 0.12,
 shadow: cardShadow(col.primary, solid),
 });
 iconSeat(slide, ctx, x + 20, slot.top + 18, String(i + 1).padStart(2, "0"), {
 onSolid: solid,
 size: 44,
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 100, TYPE.cardTitle)), {
 x: inch(x + 74),
 y: inch(slot.top + 22),
 w: inch(w - 100),
 h: inch(36),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: solid ? col.white : col.text,
 fontFace: ctx.font,
 margin: 0,
 wrap: false,
 lineSpacingMultiple: 1,
 });
 titleAccentBar(slide, ctx, x + 74, slot.top + 58, { solid, w: 40 });
 // 对比栏只吃本栏 section.img；页级单图已在 pickLayout 改走左文右图，勿再塞进左栏压扁
 const img = resolveImg(ctx, c.image);
 const kpi = firstKpi(c.lines);
 let textTop = slot.top + 78;
 const footH = 28;
 const footY = slot.top + cardH - footH - 12;
 // 用满栏宽自适应单行（禁 220 硬顶导致「三季报」被截成半句）
 cardFootChip(slide, ctx, x + 16, footY, w - 32, footH, c.lines?.[0] || c.title, {
 solid,
 });
 if (img) {
 // 图框高度按栏宽 contain，上限 180，给下文留位
 const boxH = Math.min(180, Math.round((w - 40) * 0.62));
 addImg(slide, img, x + 20, textTop, w - 40, boxH);
 textTop = textTop + boxH + 14;
 } else if (kpi) {
 // 无图：大号数字 + 原句全文（可换行）；其余要点照列，不因抽数丢掉首句语义
 slide.addText(kpi.num, {
 x: inch(x + 20),
 y: inch(textTop),
 w: inch(w - 40),
 h: inch(56),
 fontSize: TYPE.kpi,
 bold: true,
 color: solid ? col.white : col.primary,
 fontFace: ctx.font,
 margin: 0,
 align: "center",
 });
 slide.addText(String(kpi.source || kpi.label || ""), {
 x: inch(x + 20),
 y: inch(textTop + 58),
 w: inch(w - 40),
 h: inch(44),
 fontSize: TYPE.caption,
 color: solid ? col.bodyOnSolid : col.muted,
 fontFace: ctx.font,
 margin: 0,
 align: "center",
 wrap: true,
 lineSpacingMultiple: 1.1,
 });
 textTop = textTop + 108;
 }
 // 首句已在大号数字下完整展示；其余要点继续列出（为底 chip 留位）
 const rest = kpi && !img ? c.lines.slice(1) : c.lines;
 const avail = Math.max(24, footY - textTop - 10);
 const minRow = Math.ceil(bodyLinePx(TYPE.body, 1) * 1.55) + 6;
 const fitByH = Math.max(1, Math.floor(avail / minRow));
 const shown = rest.slice(0, Math.min(4, fitByH));
 const rowH = avail / Math.max(shown.length, 1);
 shown.forEach((line, li) => {
 const y = textTop + li * rowH;
 slide.addShape(S.ellipse, {
 x: inch(x + 22),
 y: inch(y + Math.max(4, (rowH - 12) / 2)),
 w: inch(12),
 h: inch(12),
 fill: { color: solid ? col.white : col.accent },
 line: { color: solid ? col.white : col.accent },
 });
 slide.addText(String(line || ""), {
 x: inch(x + 44),
 y: inch(y),
 w: inch(w - 68),
 h: inch(Math.max(minRow, rowH - 4)),
 fontSize: TYPE.body,
 color: solid ? col.bodyOnSolid : col.muted,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 wrap: true,
 lineSpacingMultiple: 1.15,
 });
 });
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + cardH + 12,
 slot.width,
 conclH,
 String(ctx.pageLead || ""),
 );
}

export function layoutThreeBenefit(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = padCards(items, 3, { minReal: 2 });
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const gap = 20;
 const conclH = 56;
 const cardH = slot.height - conclH - 12;
 const n = cards.length;
 const w = (slot.width - gap * (n - 1)) / n;
 const bars = [col.accent, col.primary, col.deep];
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(10),
 fill: { color: bars[i] },
 line: { color: bars[i] },
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 36, TYPE.cardTitle)), {
 x: inch(x + 18),
 y: inch(slot.top + 20),
 w: inch(w - 36),
 h: inch(34),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: bars[i],
 fontFace: ctx.font,
 margin: 0,
 wrap: false,
 lineSpacingMultiple: 1,
 });
 const lines = c.lines.slice(0, 4);
 const top = slot.top + 64;
 const avail = cardH - 64 - 16;
 const minRow = Math.ceil(bodyLinePx(TYPE.body, 1) * 1.55) + 8;
 const fitByH = Math.max(1, Math.floor(avail / Math.max(minRow, 44)));
 const shown = lines.slice(0, fitByH);
 const rowH = avail / Math.max(shown.length, 1);
 shown.forEach((line, li) => {
 const y = top + li * rowH;
 iconSeat(slide, ctx, x + 14, y + Math.max(0, (rowH - 36) / 2), "\u2713", {
 size: 36,
 });
 slide.addText(String(line || ""), {
 x: inch(x + 58),
 y: inch(y),
 w: inch(w - 78),
 h: inch(Math.max(minRow, rowH - 4)),
 fontSize: TYPE.body,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 valign: "middle",
 wrap: true,
 lineSpacingMultiple: 1.15,
 });
 });
 });
 // 底总结条铺满，禁三卡悬空留白
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + cardH + 12,
 slot.width,
 conclH,
 String(ctx.pageLead || ""),
 );
}

export function layoutDataTable(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = asCards(items).slice(0, 8);
 const headers = Array.isArray(ctx.tableHeaders) && ctx.tableHeaders.length >= 3
 ? ctx.tableHeaders.map((h) => String(h || "").trim() || "—")
 : ["建设模块", "建设动作", "验收结果"];
 const rows = cards.map((c) => [
 clipPoint(c.title, 18),
 clipPoint(c.lines[0] || "—", 42),
 clipPoint(c.lines[1] || c.lines[2] || "—", 28),
 ]);
 while (rows.length < 3) {
 rows.push([`S${rows.length + 1}`, "—", "—"]);
 }
 const col0 = Math.round(slot.width * 0.2);
 const col1 = Math.round(slot.width * 0.48);
 const col2 = slot.width - col0 - col1;
 // 表格页扩密度：顶栏 chip + 外框 + 行序号点 + 底总结条
 const conclH = 52;
 const metaH = 30;
 const framePad = 10;
 const indexCol = 28;
 const tableTop = slot.top + metaH + 10;
 const tableH = Math.max(160, slot.height - conclH - metaH - 22);
 // 顶栏：短标 + 列名 chip
 slide.addText("数据对照", {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(100),
 h: inch(metaH),
 fontSize: TYPE.tag,
 bold: true,
 color: col.accent,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 });
 headers.slice(0, 3).forEach((h, i) => {
 const chipW = 110;
 const cx = slot.left + 108 + i * (chipW + 10);
 slide.addShape(S.roundRect, {
 x: inch(cx),
 y: inch(slot.top + 2),
 w: inch(chipW),
 h: inch(metaH - 4),
 fill: { color: col.cardBg },
 line: { color: col.border, pt: 0.5 },
 rectRadius: 0.12,
 });
 slide.addText(clipPoint(h, 6), {
 x: inch(cx + 6),
 y: inch(slot.top + 2),
 w: inch(chipW - 12),
 h: inch(metaH - 4),
 fontSize: TYPE.caption,
 color: col.text,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
 });
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(tableTop),
 w: inch(slot.width),
 h: inch(tableH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.06,
 shadow: cardShadow(col.primary, false),
 });
 // 表头左侧强调条
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(tableTop),
 w: inch(8),
 h: inch(44),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 // 行序号点（抬 sp，对齐  序号语言）
 const headerBand = 44;
 const bodyTop = tableTop + framePad + headerBand;
 const bodyH = Math.max(40, tableH - framePad * 2 - headerBand);
 const rowH = bodyH / rows.length;
 rows.forEach((_, i) => {
 const cy = bodyTop + i * rowH + Math.max(0, (rowH - 14) / 2);
 slide.addShape(S.ellipse, {
 x: inch(slot.left + 14),
 y: inch(cy),
 w: inch(14),
 h: inch(14),
 fill: { color: i === 0 ? col.accent : i === 1 ? col.primary : col.deep },
 line: { color: i === 0 ? col.accent : i === 1 ? col.primary : col.deep },
 });
 slide.addText(String(i + 1), {
 x: inch(slot.left + 14),
 y: inch(cy),
 w: inch(14),
 h: inch(14),
 fontSize: 8,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
 });
 const tableLeft = slot.left + framePad + indexCol;
 const tableW = slot.width - framePad * 2 - indexCol;
 slide.addTable(
 [
 headers.map((h) => ({
 text: h,
 options: { bold: true, color: col.white, fill: { color: col.primary } },
 })),
 ...rows.map((r, i) =>
 r.map((cell, j) => ({
 text: cell,
 options: {
 color: j === 0 ? (i === 0 ? col.accent : i === 1 ? col.primary : col.deep) : col.text,
 fill: { color: i % 2 === 0 ? col.cardBg : col.white },
 fontFace: ctx.font,
 fontSize: j === 0 ? 14 : Math.min(TYPE.body, 14),
 bold: j === 0,
 },
 })),
 ),
 ],
 {
 x: inch(tableLeft),
 y: inch(tableTop + framePad),
 w: inch(tableW),
 h: inch(tableH - framePad * 2),
 colW: [inch(col0 - 8), inch(col1 - 8), inch(col2 - 8)],
 border: [{ pt: 0.5, color: col.border }],
 fontFace: ctx.font,
 fontSize: Math.min(TYPE.body, 14),
 valign: "middle",
 },
 );
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + slot.height - conclH,
 slot.width,
 conclH,
 String(ctx.pageLead || ""),
 );
}

export function layoutPhotoPair(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 2);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const imgs = (ctx.pageImages || [])
 .map((rel) => resolveImg(ctx, rel))
 .filter(Boolean);
 // 仅 1 张图：改走左文右图，避免第二栏空灰图框
 if (imgs.length === 1) {
 layoutMediaSplit(slide, slot, items, ctx);
 return;
 }
 const gap = 24;
 const conclH = 52;
 const cardH = slot.height - conclH - 12;
 const w = (slot.width - gap) / 2;
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 const img = resolveImg(ctx, c.image) || imgs[i] || null;
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 if (img) addImg(slide, img, x + 14, slot.top + 14, w - 28, 180);
 else paintStatSeat(slide, ctx, x + 14, slot.top + 14, w - 28, 180, c.lines, i === 1);
 slide.addText(c.title, {
 x: inch(x + 18),
 y: inch(slot.top + 206),
 w: inch(w - 36),
 h: inch(30),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(bulletText(c.lines, 3), {
 x: inch(x + 18),
 y: inch(slot.top + 242),
 w: inch(w - 36),
 h: inch(cardH - 256),
 fontSize: TYPE.body,
 color: col.muted,
 fontFace: ctx.font,
 ...bodyTextOpts({ valign: "top" }),
 });
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + cardH + 12,
 slot.width,
 conclH,
 String(ctx.pageLead || ""),
 );
}

/** 只取真实栏目（过滤空/n/a/待补充）；不足时由 padCards 补格或调用方降级 */
function realCards(items, max) {
 return asCards(items)
 .slice(0, max)
 .filter((c) => {
 const t = String(c.title || "").trim();
 const line0 = String(c.lines?.[0] || "").trim();
 if (!t && !line0) return false;
 if (/^n\/a$/i.test(t) || /^n\/a$/i.test(line0)) return false;
 if (t === "待补充" || line0 === "待补充") return false;
 return true;
 });
}

/**
 * 真实栏目 + n/a 补到 target（用户确认可接受垫卡，避免薄大纲半空）。
 * 真实栏 < minReal 时不垫，交给调用方 demote / sparse。
 */
function padCards(items, target, { minReal = 1 } = {}) {
 const real = realCards(items, target);
 if (real.length < minReal) return real;
 const out = real.slice();
 while (out.length < target) {
 out.push({ title: "n/a", lines: ["n/a"], body: "n/a", image: null });
 }
 return out;
}

function leadOf(ctx, fallback = "") {
 const raw = String(ctx?.pageLead || "").trim();
 return raw || fallback;
}

/** 栏数不足时的叶子兜底：单卡铺满 + 底条（禁止版式互相 demote 死循环） */
function layoutSparseFallback(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 5);
 const c = cards[0] || {
 title: String(ctx?.pageTitle || ctx?.pageLead || "内容").trim() || "内容",
 lines: [" "],
 };
 const conclH = 52;
 const cardH = slot.height - conclH - 12;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(slot.width),
 h: inch(cardH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(8),
 h: inch(cardH),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(slot.width - 48, TYPE.cardTitle)), {
 x: inch(slot.left + 28),
 y: inch(slot.top + 20),
 w: inch(slot.width - 56),
 h: inch(36),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 4), {
 x: slot.left + 28,
 y: slot.top + 68,
 w: slot.width - 56,
 h: cardH - 88,
 color: col.muted,
 maxLines: 4,
 });
 conclBar(slide, ctx, slot.left, slot.top + cardH + 12, slot.width, conclH, leadOf(ctx, c.title));
}

/** 文本要点：左序号轨 + 右短句栈（≠对比双栏） */
export function layoutTextList(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 5);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const gap = 10;
 const areaH = slot.height - conclH - gap;
 const rowH = areaH / cards.length;
 cards.forEach((c, i) => {
 const y = slot.top + i * rowH;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(y),
 w: inch(slot.width),
 h: inch(rowH - 6),
 fill: { color: i % 2 === 0 ? col.white : col.cardBg },
 line: { color: col.border, pt: 0.75 },
 rectRadius: 0.06,
 });
 numDot(slide, ctx, slot.left + 16, y + Math.max(8, (rowH - 6 - 40) / 2), String(i + 1).padStart(2, "0"), null, 40);
 slide.addText(clipPoint(c.title, maxCharsForWidth(slot.width - 100, TYPE.cardTitle)), {
 x: inch(slot.left + 72),
 y: inch(y + 8),
 w: inch(slot.width - 96),
 h: inch(28),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: slot.left + 72,
 y: y + 38,
 w: slot.width - 96,
 h: Math.max(28, rowH - 52),
 color: col.muted,
 maxLines: 2,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + areaH + gap, slot.width, conclH, leadOf(ctx, cards[0]?.title || ""));
}

/** 图标加文字：三列竖卡，顶图标座 + 标题 + 说明（≠三重收益顶色条） */
export function layoutCheckThreeCol(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 let cards = padCards(items, 3, { minReal: 2 });
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const n = Math.min(3, Math.max(2, cards.length));
 cards = cards.slice(0, n);
 const gap = 18;
 const conclH = 52;
 const cardH = slot.height - conclH - 12;
 const w = (slot.width - gap * (n - 1)) / n;
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.1,
 shadow: cardShadow(col.primary, false),
 });
 iconSeat(slide, ctx, x + (w - 48) / 2, slot.top + 22, String(i + 1).padStart(2, "0"), { size: 48 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 28, TYPE.cardTitle)), {
 x: inch(x + 14),
 y: inch(slot.top + 86),
 w: inch(w - 28),
 h: inch(36),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 });
 titleAccentBar(slide, ctx, x + (w - 36) / 2, slot.top + 128, { w: 36 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 3), {
 x: x + 16,
 y: slot.top + 144,
 w: w - 32,
 h: cardH - 160,
 color: col.muted,
 maxLines: 3,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + cardH + 12, slot.width, conclH, leadOf(ctx));
}

/** 横向流程：等分阶段卡 + 箭头（≠演进步骤的现在/未来双栏） */
export function layoutHFlow(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 // 最多 4 阶段；仅 2 真栏时垫到 3
 let cards = realCards(items, 4);
 if (cards.length === 2) cards = padCards(items, 3, { minReal: 2 });
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const gap = 12;
 const arrowW = 28;
 const n = cards.length;
 const cardH = slot.height - conclH - 16;
 const usable = slot.width - arrowW * (n - 1);
 const w = usable / n;
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + arrowW);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: i === n - 1 ? col.primary : col.white },
 line: { color: i === n - 1 ? col.primary : col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, i === n - 1),
 });
 const onSolid = i === n - 1;
 numDot(slide, ctx, x + 14, slot.top + 16, String(i + 1).padStart(2, "0"), null, 36, onSolid);
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 28, TYPE.cardTitle)), {
 x: inch(x + 14),
 y: inch(slot.top + 64),
 w: inch(w - 28),
 h: inch(40),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: onSolid ? col.white : col.primary,
 fontFace: ctx.font,
 margin: 0,
 wrap: true,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 3), {
 x: x + 14,
 y: slot.top + 114,
 w: w - 28,
 h: cardH - 130,
 color: onSolid ? col.bodyOnSolid : col.muted,
 maxLines: 3,
 });
 if (i < n - 1) {
 const ax = x + w + 4;
 const ay = slot.top + cardH / 2 - 10;
 slide.addShape(S.rightArrow, {
 x: inch(ax),
 y: inch(ay),
 w: inch(arrowW - 8),
 h: inch(20),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 }
 });
 conclBar(slide, ctx, slot.left, slot.top + cardH + 12, slot.width, conclH, leadOf(ctx));
}

/** 纵向时间线：左轴刻度 + 右阶段卡 + 底 KPI 条 */
export function layoutVTimeline(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 4);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const kpiH = 78;
 const gap = 10;
 const axisX = slot.left + 22;
 const cardLeft = slot.left + 70;
 const cardW = slot.width - 70;
 const areaH = slot.height - conclH - kpiH - gap * 2;
 const rowH = areaH / cards.length;
 // 竖轴 + 顶/底端帽
 slide.addShape(S.rect, {
 x: inch(axisX + 11),
 y: inch(slot.top + 6),
 w: inch(5),
 h: inch(areaH - 12),
 fill: { color: col.primary },
 line: { color: col.primary },
 });
 cards.forEach((c, i) => {
 const y = slot.top + i * rowH;
 const cy = y + Math.min(22, rowH * 0.2);
 const node = i === cards.length - 1 ? col.accent : col.primary;
 // 轴刻度横短线
 slide.addShape(S.rect, {
 x: inch(axisX + 4),
 y: inch(cy + 10),
 w: inch(18),
 h: inch(3),
 fill: { color: node },
 line: { color: node },
 });
 slide.addShape(S.ellipse, {
 x: inch(axisX),
 y: inch(cy),
 w: inch(28),
 h: inch(28),
 fill: { color: node },
 line: { color: node },
 });
 slide.addText(String(i + 1).padStart(2, "0"), {
 x: inch(axisX),
 y: inch(cy),
 w: inch(28),
 h: inch(28),
 fontSize: 11,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
 slide.addShape(S.roundRect, {
 x: inch(cardLeft),
 y: inch(y + 4),
 w: inch(cardW),
 h: inch(rowH - 8),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.06,
 shadow: cardShadow(col.primary, false),
 });
 // 卡左侧色条
 slide.addShape(S.rect, {
 x: inch(cardLeft),
 y: inch(y + 4),
 w: inch(6),
 h: inch(rowH - 8),
 fill: { color: node },
 line: { color: node },
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(cardW - 36, TYPE.cardTitle)), {
 x: inch(cardLeft + 18),
 y: inch(y + 12),
 w: inch(cardW - 36),
 h: inch(26),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: cardLeft + 18,
 y: y + 42,
 w: cardW - 36,
 h: Math.max(24, rowH - 56),
 color: col.muted,
 maxLines: 2,
 });
 });
 // 底 KPI 条
 const kpiY = slot.top + areaH + gap;
 const kpiN = Math.min(4, cards.length);
 const kpiW = (slot.width - gap * (kpiN - 1)) / kpiN;
 cards.slice(0, kpiN).forEach((c, i) => {
 const x = slot.left + i * (kpiW + gap);
 const kpi = firstKpi(c.lines);
 const solid = i === 0;
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(kpiY),
 w: inch(kpiW),
 h: inch(kpiH),
 fill: { color: solid ? col.primary : col.cardBg },
 line: { color: solid ? col.primary : col.border, pt: 1 },
 rectRadius: 0.06,
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(kpiY),
 w: inch(kpiW),
 h: inch(6),
 fill: { color: solid ? col.accent : col.primary },
 line: { color: solid ? col.accent : col.primary },
 });
 slide.addText(kpi ? kpi.num : clipPoint(c.title, 8), {
 x: inch(x + 8),
 y: inch(kpiY + 12),
 w: inch(kpiW - 16),
 h: inch(34),
 fontSize: kpi ? Math.min(TYPE.kpi, 28) : TYPE.cardTitle,
 bold: true,
 color: solid ? col.white : col.primary,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 });
 slide.addText(clipPoint(kpi ? kpi.source || c.title : c.lines[0] || c.title, 14), {
 x: inch(x + 8),
 y: inch(kpiY + 48),
 w: inch(kpiW - 16),
 h: inch(24),
 fontSize: TYPE.caption,
 color: solid ? col.bodyOnSolid : col.muted,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 wrap: false,
 });
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + slot.height - conclH,
 slot.width,
 conclH,
 leadOf(ctx),
 );
}

/** 矩阵网格：2×2 或六宫 3×2；末格可实心强调 */
export function layoutMatrix(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 let cards = realCards(items, 6);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 // ≥5 → 六宫垫满 6；否则垫满 2×2
 const six = cards.length >= 5;
 const cols = six ? 3 : 2;
 const rows = six ? 2 : 2;
 const need = six ? 6 : 4;
 cards = padCards(items, need, { minReal: 2 }).slice(0, need);
 const gap = 12;
 const conclH = 52;
 const metaH = six ? 28 : 0;
 const areaH = slot.height - conclH - 12 - metaH;
 if (six) {
 slide.addText("六宫要点", {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(120),
 h: inch(metaH),
 fontSize: TYPE.tag,
 bold: true,
 color: col.accent,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 });
 }
 const gridTop = slot.top + metaH;
 const cellW = (slot.width - gap * (cols - 1)) / cols;
 const cellH = (areaH - gap * (rows - 1)) / rows;
 cards.forEach((c, i) => {
 const r = Math.floor(i / cols);
 const cidx = i % cols;
 const x = slot.left + cidx * (cellW + gap);
 const y = gridTop + r * (cellH + gap);
 const solid = i === cards.length - 1 && cards.length >= 3;
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(cellW),
 h: inch(cellH),
 fill: { color: solid ? col.primary : col.white },
 line: { color: solid ? col.primary : col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, solid),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(cellW),
 h: inch(6),
 fill: { color: solid ? col.accent : [col.accent, col.primary, col.deep][i % 3] },
 line: { color: solid ? col.accent : col.primary },
 });
 numDot(slide, ctx, x + 12, y + 16, String(i + 1).padStart(2, "0"), null, 32, solid);
 slide.addText(clipPoint(c.title, maxCharsForWidth(cellW - 24, TYPE.cardTitle)), {
 x: inch(x + 12),
 y: inch(y + 56),
 w: inch(cellW - 24),
 h: inch(32),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: solid ? col.white : col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: x + 12,
 y: y + 92,
 w: cellW - 24,
 h: Math.max(20, cellH - 104),
 color: solid ? col.bodyOnSolid : col.muted,
 maxLines: 2,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + metaH + areaH + 12, slot.width, conclH, leadOf(ctx));
}

/** 大号数字 / KPI 塔：2–4 巨数块（≠三重收益三等分说明卡） */
export function layoutKpi(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = padCards(items, 3, { minReal: 1 });
 if (cards.length < 1) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 // KPI 塔：不等高（首卡最高），巨数居中
 const use = cards.slice(0, Math.min(4, Math.max(1, cards.length)));
 const gap = 14;
 const conclH = 52;
 const maxH = slot.height - conclH - 12;
 const n = use.length;
 const w = (slot.width - gap * (n - 1)) / n;
 const heightScale = n === 1 ? [1] : n === 2 ? [1, 0.82] : n === 3 ? [1, 0.78, 0.88] : [1, 0.72, 0.86, 0.78];
 use.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 const cardH = Math.round(maxH * heightScale[i]);
 const y = slot.top + (maxH - cardH);
 const solid = i === 0;
 const kpi = firstKpi(c.lines) || firstKpi([c.title]);
 const barColor = solid ? col.accent : [col.accent, col.primary, col.deep, col.warn][i % 4];
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(cardH),
 fill: { color: solid ? col.primary : col.white },
 line: { color: solid ? col.primary : col.border, pt: 1 },
 rectRadius: 0.1,
 shadow: cardShadow(col.primary, solid),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(y),
 w: inch(w),
 h: inch(10),
 fill: { color: barColor },
 line: { color: barColor },
 });
 slide.addText(kpi ? kpi.num : clipPoint(c.title, 6), {
 x: inch(x + 10),
 y: inch(y + 28),
 w: inch(w - 20),
 h: inch(Math.min(72, Math.round(cardH * 0.28))),
 fontSize: solid ? Math.min(TYPE.kpi + 8, 48) : Math.min(TYPE.kpi, 36),
 bold: true,
 color: solid ? col.white : col.primary,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 20, TYPE.cardTitle)), {
 x: inch(x + 10),
 y: inch(y + Math.min(110, Math.round(cardH * 0.36))),
 w: inch(w - 20),
 h: inch(40),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: solid ? col.white : col.text,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 wrap: true,
 });
 const bodyTop = y + Math.min(160, Math.round(cardH * 0.5));
 paintFitBullets(slide, ctx, (kpi ? c.lines.filter((l) => l !== kpi.source) : c.lines).slice(0, 3), {
 x: x + 12,
 y: bodyTop,
 w: w - 24,
 h: Math.max(24, y + cardH - bodyTop - 14),
 color: solid ? col.bodyOnSolid : col.muted,
 maxLines: 3,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + maxH + 12, slot.width, conclH, leadOf(ctx));
}

/** 开列清单：左勾选轨 + 右说明（≠清单侧栏成果条） */
export function layoutOpenList(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 5);
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const gap = 8;
 const areaH = slot.height - conclH - gap;
 const rowH = areaH / cards.length;
 cards.forEach((c, i) => {
 const y = slot.top + i * (rowH);
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(y),
 w: inch(slot.width),
 h: inch(rowH - 6),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.06,
 });
 iconSeat(slide, ctx, slot.left + 14, y + Math.max(6, (rowH - 6 - 40) / 2), "\u2713", { size: 40 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(slot.width - 90, TYPE.cardTitle)), {
 x: inch(slot.left + 68),
 y: inch(y + 10),
 w: inch(slot.width - 88),
 h: inch(26),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: slot.left + 68,
 y: y + 40,
 w: slot.width - 88,
 h: Math.max(24, rowH - 54),
 color: col.muted,
 maxLines: 2,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + areaH + gap, slot.width, conclH, leadOf(ctx));
}

/** 四列竖卡：等分 3–4 列（≠痛点墙 2+N） */
export function layoutFourCol(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 let cards = padCards(items, 4, { minReal: 3 });
 if (cards.length < 3) {
 // 不足 3 真栏时不硬铺四列空格
 if (cards.length < 2) layoutSparseFallback(slide, slot, items, ctx);
 else layoutCompare(slide, slot, items, ctx);
 return;
 }
 cards = cards.slice(0, 4);
 const n = cards.length;
 const gap = 14;
 const conclH = 52;
 const cardH = slot.height - conclH - 12;
 const w = (slot.width - gap * (n - 1)) / n;
 const bars = [col.accent, col.primary, col.deep, col.warn];
 cards.forEach((c, i) => {
 const x = slot.left + i * (w + gap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(cardH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(w),
 h: inch(10),
 fill: { color: bars[i % bars.length] },
 line: { color: bars[i % bars.length] },
 });
 slide.addText(String(i + 1).padStart(2, "0"), {
 x: inch(x + 12),
 y: inch(slot.top + 22),
 w: inch(w - 24),
 h: inch(28),
 fontSize: 22,
 bold: true,
 color: bars[i % bars.length],
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(w - 24, TYPE.cardTitle)), {
 x: inch(x + 12),
 y: inch(slot.top + 54),
 w: inch(w - 24),
 h: inch(48),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 wrap: true,
 });
 titleAccentBar(slide, ctx, x + 12, slot.top + 108, { w: 28 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 4), {
 x: x + 12,
 y: slot.top + 122,
 w: w - 24,
 h: cardH - 136,
 color: col.muted,
 maxLines: 4,
 });
 });
 conclBar(slide, ctx, slot.left, slot.top + cardH + 12, slot.width, conclH, leadOf(ctx));
}

/** 陈述底条：大号主张句 + 中段短要点 + 底 ink 条（≠文本要点序号轨） */
export function layoutStatementBar(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 4);
 const statement =
 String(ctx?.pageLead || "").trim() ||
 cards[0]?.title ||
 String(ctx?.pageTitle || "").trim() ||
 "核心主张";
 const conclH = 56;
 const footH = 72;
 const gap = 14;
 const midH = slot.height - conclH - footH - gap * 2;
 // 顶：主张卡
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(slot.width),
 h: inch(midH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.1,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(10),
 h: inch(midH),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 slide.addText(clipPoint(statement, maxCharsForWidth(slot.width - 80, 28)), {
 x: inch(slot.left + 36),
 y: inch(slot.top + 28),
 w: inch(slot.width - 72),
 h: inch(Math.min(96, midH * 0.42)),
 fontSize: 26,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 wrap: true,
 lineSpacingMultiple: 1.25,
 });
 const tips = cards
 .flatMap((c) => [c.title, ...(c.lines || [])])
 .map((t) => String(t || "").trim())
 .filter((t) => t && t !== statement && !/^n\/a$/i.test(t))
 .slice(0, 3);
 if (tips.length) {
 paintFitBullets(slide, ctx, tips, {
 x: slot.left + 36,
 y: slot.top + Math.min(140, midH * 0.5),
 w: slot.width - 72,
 h: Math.max(40, midH - Math.min(140, midH * 0.5) - 20),
 color: col.muted,
 maxLines: 3,
 });
 }
 // 中：ink 色块条（短洞察）
 const inkY = slot.top + midH + gap;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(inkY),
 w: inch(slot.width),
 h: inch(footH),
 fill: { color: col.deep },
 line: { color: col.deep },
 rectRadius: 0.08,
 });
 const inkLine =
 tips[0] ||
 String(cards[0]?.lines?.[0] || cards[1]?.title || statement).trim();
 slide.addText(clipPoint(inkLine, maxCharsForWidth(slot.width - 56, TYPE.concl)), {
 x: inch(slot.left + 28),
 y: inch(inkY),
 w: inch(slot.width - 56),
 h: inch(footH),
 fontSize: TYPE.concl,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 wrap: false,
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + midH + gap + footH + gap,
 slot.width,
 conclH,
 leadOf(ctx, statement),
 );
}

/** 横条图：有 ≥2 个可解析数值才画；否则降级 KPI 塔 */
export function layoutHBar(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 6);
 const rows = cards
 .map((c) => {
 const kpi = firstKpi(c.lines) || firstKpi([c.title]);
 if (!kpi) return null;
 const m = String(kpi.num).match(/(\d+(?:\.\d+)?)/);
 const val = m ? Number(m[1]) : NaN;
 if (!Number.isFinite(val)) return null;
 return { title: c.title, kpi, val, lines: c.lines };
 })
 .filter(Boolean);
 if (rows.length < 2) {
 layoutKpi(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const gap = 10;
 const areaH = slot.height - conclH - gap;
 const rowH = areaH / rows.length;
 const maxVal = Math.max(...rows.map((r) => r.val), 1);
 const labelW = Math.round(slot.width * 0.28);
 const numW = 88;
 const barMax = slot.width - labelW - numW - 24;
 rows.forEach((r, i) => {
 const y = slot.top + i * rowH;
 const barW = Math.max(24, Math.round((r.val / maxVal) * barMax));
 slide.addText(clipPoint(r.title, maxCharsForWidth(labelW - 8, TYPE.cardTitle)), {
 x: inch(slot.left),
 y: inch(y + 8),
 w: inch(labelW - 8),
 h: inch(Math.max(28, rowH - 16)),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 valign: "middle",
 margin: 0,
 wrap: true,
 });
 const barY = y + Math.max(10, (rowH - 28) / 2);
 slide.addShape(S.roundRect, {
 x: inch(slot.left + labelW),
 y: inch(barY),
 w: inch(barMax),
 h: inch(28),
 fill: { color: col.cardBg },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.06,
 });
 slide.addShape(S.roundRect, {
 x: inch(slot.left + labelW),
 y: inch(barY),
 w: inch(barW),
 h: inch(28),
 fill: { color: i === 0 ? col.accent : col.primary },
 line: { color: i === 0 ? col.accent : col.primary },
 rectRadius: 0.06,
 });
 slide.addText(String(r.kpi.num), {
 x: inch(slot.left + labelW + barMax + 8),
 y: inch(y + 8),
 w: inch(numW - 8),
 h: inch(Math.max(28, rowH - 16)),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 valign: "middle",
 align: "right",
 margin: 0,
 });
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + areaH + gap,
 slot.width,
 conclH,
 leadOf(ctx),
 );
}

/** 左墨右卡：左实心主张墨块 + 右三张叠卡（≠三重收益三等分） */
export function layoutInkThree(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = padCards(items, 3, { minReal: 2 });
 if (cards.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 const gap = 14;
 const conclH = 52;
 const areaH = slot.height - conclH - gap;
 const leftW = Math.round(slot.width * 0.34);
 const rightW = slot.width - leftW - gap;
 const inkTitle =
 String(ctx?.pageLead || "").trim() ||
 cards[0]?.title ||
 String(ctx?.pageTitle || "").trim() ||
 "关键主张";
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(leftW),
 h: inch(areaH),
 fill: { color: col.deep },
 line: { color: col.deep },
 rectRadius: 0.1,
 shadow: cardShadow(col.primary, true),
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(leftW),
 h: inch(10),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 slide.addText(clipPoint(inkTitle, maxCharsForWidth(leftW - 36, 20)), {
 x: inch(slot.left + 18),
 y: inch(slot.top + 36),
 w: inch(leftW - 36),
 h: inch(120),
 fontSize: 20,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 margin: 0,
 wrap: true,
 lineSpacingMultiple: 1.3,
 });
 const inkBody = (cards[0]?.lines || []).slice(0, 3);
 paintFitBullets(slide, ctx, inkBody, {
 x: slot.left + 18,
 y: slot.top + 170,
 w: leftW - 36,
 h: Math.max(60, areaH - 200),
 color: col.bodyOnSolid,
 maxLines: 3,
 });
 const rightCards = cards.slice(0, 3);
 const rowH = (areaH - gap * (rightCards.length - 1)) / rightCards.length;
 rightCards.forEach((c, i) => {
 const y = slot.top + i * (rowH + gap);
 slide.addShape(S.roundRect, {
 x: inch(slot.left + leftW + gap),
 y: inch(y),
 w: inch(rightW),
 h: inch(rowH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(slot.left + leftW + gap),
 y: inch(y),
 w: inch(8),
 h: inch(rowH),
 fill: { color: [col.accent, col.primary, col.warn][i % 3] },
 line: { color: [col.accent, col.primary, col.warn][i % 3] },
 });
 slide.addText(String(i + 1).padStart(2, "0"), {
 x: inch(slot.left + leftW + gap + 20),
 y: inch(y + 10),
 w: inch(48),
 h: inch(24),
 fontSize: 16,
 bold: true,
 color: [col.accent, col.primary, col.warn][i % 3],
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(rightW - 40, TYPE.cardTitle)), {
 x: inch(slot.left + leftW + gap + 20),
 y: inch(y + 36),
 w: inch(rightW - 40),
 h: inch(28),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 margin: 0,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: slot.left + leftW + gap + 20,
 y: y + 68,
 w: rightW - 40,
 h: Math.max(20, rowH - 80),
 color: col.muted,
 maxLines: 2,
 });
 });
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + areaH + gap,
 slot.width,
 conclH,
 leadOf(ctx, inkTitle),
 );
}

/** 主视觉图：大图井 + 底说明条；无图降级陈述底条 */
export function layoutImageHero(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const cards = realCards(items, 3);
 const imgRel =
 cards.find((c) => c.image)?.image ||
 (Array.isArray(ctx?.pageImages) ? ctx.pageImages[0] : null);
 const abs = resolveImg(ctx, imgRel);
 if (!abs) {
 layoutStatementBar(slide, slot, items, ctx);
 return;
 }
 const conclH = 52;
 const capH = 64;
 const gap = 12;
 const imgH = slot.height - conclH - capH - gap * 2;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(slot.top),
 w: inch(slot.width),
 h: inch(imgH),
 fill: { color: col.cardBg },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.1,
 });
 addImg(slide, abs, slot.left + 8, slot.top + 8, slot.width - 16, imgH - 16, {
 mode: "well",
 align: "center",
 });
 const capY = slot.top + imgH + gap;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(capY),
 w: inch(slot.width),
 h: inch(capH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 });
 const capTitle =
 cards[0]?.title ||
 String(ctx?.pageTitle || "").trim() ||
 "主视觉";
 slide.addText(clipPoint(capTitle, maxCharsForWidth(slot.width - 40, TYPE.cardTitle)), {
 x: inch(slot.left + 20),
 y: inch(capY + 8),
 w: inch(slot.width - 40),
 h: inch(24),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 });
 slide.addText(
 clipPoint(
 String(cards[0]?.lines?.[0] || ctx?.pageLead || "").trim() || " ",
 maxCharsForWidth(slot.width - 40, TYPE.body),
 ),
 {
 x: inch(slot.left + 20),
 y: inch(capY + 34),
 w: inch(slot.width - 40),
 h: inch(22),
 fontSize: TYPE.body,
 color: col.muted,
 fontFace: ctx.font,
 margin: 0,
 },
 );
 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + imgH + gap + capH + gap,
 slot.width,
 conclH,
 leadOf(ctx, capTitle),
 );
}

/**
 * 系统图：上端调用方 → 中枢纽底座 → 下资产层（对齐「统一知识服务底座」样张骨架）。
 * 栏约定：带「底座|平台|中枢|中台|服务层」的栏优先作枢纽；其余上端作调用方、末栏作资产层；不足 n/a 垫。
 */
export function layoutSystemHub(slide, slot, items, ctx) {
 const col = C(ctx);
 const S = ctx.shapes;
 const raw = realCards(items, 6);
 if (raw.length < 2) {
 layoutSparseFallback(slide, slot, items, ctx);
 return;
 }
 let hubIdx = raw.findIndex((c) =>
 /底座|平台|中枢|中台|服务层|统一检索|知识服务/.test(String(c.title || "")),
 );
 if (hubIdx < 0) {
 // 无显式枢纽栏：用 lead/title 作枢纽题，栏目全作上下层
 hubIdx = -1;
 }
 const hubCard =
 hubIdx >= 0
 ? raw[hubIdx]
 : {
 title:
 leadOf(ctx) ||
 String(ctx?.pageTitle || "").trim() ||
 "统一服务底座",
 lines: (raw[0]?.lines || []).slice(0, 4),
 };
 const rest = hubIdx >= 0 ? raw.filter((_, i) => i !== hubIdx) : raw.slice();
 let baseCard =
 rest.length >= 2
 ? rest[rest.length - 1]
 : {
 title: "知识资产层",
 lines: ["源文档", "元数据", "权限", "版本"],
 };
 let spokes = rest.length >= 2 ? rest.slice(0, -1) : rest.slice(0, 1);
 // 调用方不足 3：手垫 n/a；多于 4：截断
 while (spokes.length >= 1 && spokes.length < 3) {
 spokes.push({ title: "n/a", lines: ["n/a"], body: "n/a", image: null });
 }
 spokes = spokes.slice(0, 4);

 const gap = 12;
 const conclH = 52;
 const areaH = slot.height - conclH - gap;
 const spokeH = Math.round(areaH * 0.26);
 const hubH = Math.round(areaH * 0.4);
 const baseH = areaH - spokeH - hubH - gap * 2;
 const spokeN = Math.max(1, spokes.length);
 const spokeW = (slot.width - gap * (spokeN - 1)) / spokeN;

 // —— 上：调用方 ——
 spokes.forEach((c, i) => {
 const x = slot.left + i * (spokeW + gap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(spokeW),
 h: inch(spokeH),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 shadow: cardShadow(col.primary, false),
 });
 slide.addShape(S.rect, {
 x: inch(x),
 y: inch(slot.top),
 w: inch(spokeW),
 h: inch(6),
 fill: { color: [col.accent, col.primary, col.deep, col.warn][i % 4] },
 line: { color: col.primary },
 });
 slide.addText(clipPoint(c.title, maxCharsForWidth(spokeW - 20, TYPE.cardTitle)), {
 x: inch(x + 10),
 y: inch(slot.top + 16),
 w: inch(spokeW - 20),
 h: inch(36),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.text,
 fontFace: ctx.font,
 align: "center",
 margin: 0,
 wrap: true,
 });
 paintFitBullets(slide, ctx, c.lines.slice(0, 2), {
 x: x + 10,
 y: slot.top + 56,
 w: spokeW - 20,
 h: Math.max(20, spokeH - 68),
 color: col.muted,
 maxLines: 2,
 });
 // 向下连接短条
 const cx = x + spokeW / 2 - 2;
 slide.addShape(S.rect, {
 x: inch(cx),
 y: inch(slot.top + spokeH),
 w: inch(4),
 h: inch(gap),
 fill: { color: col.border },
 line: { color: col.border },
 });
 });

 // —— 中：枢纽底座 ——
 const hubY = slot.top + spokeH + gap;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(hubY),
 w: inch(slot.width),
 h: inch(hubH),
 fill: { color: col.primary },
 line: { color: col.primary },
 rectRadius: 0.1,
 shadow: cardShadow(col.primary, true),
 });
 slide.addShape(S.rect, {
 x: inch(slot.left),
 y: inch(hubY),
 w: inch(slot.width),
 h: inch(8),
 fill: { color: col.accent },
 line: { color: col.accent },
 });
 slide.addText(
 clipPoint(hubCard.title, maxCharsForWidth(slot.width - 48, 22)),
 {
 x: inch(slot.left + 24),
 y: inch(hubY + 20),
 w: inch(slot.width - 48),
 h: inch(36),
 fontSize: 22,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 margin: 0,
 },
 );
 // 能力芯片：枢纽 lines，横排小胶囊
 const caps = (hubCard.lines || [])
 .map((t) => String(t || "").trim())
 .filter((t) => t && !/^n\/a$/i.test(t))
 .slice(0, 4);
 if (caps.length) {
 const chipGap = 10;
 const chipH = 36;
 const chipY = hubY + 68;
 const chipW = (slot.width - 48 - chipGap * (caps.length - 1)) / caps.length;
 caps.forEach((t, i) => {
 const x = slot.left + 24 + i * (chipW + chipGap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(chipY),
 w: inch(chipW),
 h: inch(chipH),
 fill: { color: col.deep },
 line: { color: col.deep },
 rectRadius: 0.06,
 });
 slide.addText(clipPoint(t, maxCharsForWidth(chipW - 12, TYPE.caption)), {
 x: inch(x + 6),
 y: inch(chipY),
 w: inch(chipW - 12),
 h: inch(chipH),
 fontSize: TYPE.caption,
 bold: true,
 color: col.white,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 wrap: false,
 });
 });
 } else {
 paintFitBullets(slide, ctx, ["统一检索", "权限校验", "版本管理"], {
 x: slot.left + 24,
 y: hubY + 68,
 w: slot.width - 48,
 h: hubH - 88,
 color: col.bodyOnSolid,
 maxLines: 3,
 });
 }
 // 枢纽 → 资产层连接
 slide.addShape(S.rect, {
 x: inch(slot.left + slot.width / 2 - 2),
 y: inch(hubY + hubH),
 w: inch(4),
 h: inch(gap),
 fill: { color: col.border },
 line: { color: col.border },
 });

 // —— 下：资产层 ——
 const baseY = hubY + hubH + gap;
 slide.addShape(S.roundRect, {
 x: inch(slot.left),
 y: inch(baseY),
 w: inch(slot.width),
 h: inch(baseH),
 fill: { color: col.cardBg },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.08,
 });
 slide.addText(
 clipPoint(baseCard.title, maxCharsForWidth(slot.width - 40, TYPE.cardTitle)),
 {
 x: inch(slot.left + 20),
 y: inch(baseY + 10),
 w: inch(slot.width - 40),
 h: inch(26),
 fontSize: TYPE.cardTitle,
 bold: true,
 color: col.primary,
 fontFace: ctx.font,
 margin: 0,
 },
 );
 const tags = (baseCard.lines || [])
 .map((t) => String(t || "").trim())
 .filter((t) => t && !/^n\/a$/i.test(t))
 .slice(0, 6);
 if (tags.length) {
 const tagGap = 8;
 const tagH = Math.max(28, baseH - 48);
 const tagW = (slot.width - 40 - tagGap * (tags.length - 1)) / tags.length;
 tags.forEach((t, i) => {
 const x = slot.left + 20 + i * (tagW + tagGap);
 slide.addShape(S.roundRect, {
 x: inch(x),
 y: inch(baseY + 40),
 w: inch(tagW),
 h: inch(Math.min(tagH, 40)),
 fill: { color: col.white },
 line: { color: col.border, pt: 1 },
 rectRadius: 0.06,
 });
 slide.addText(clipPoint(t, maxCharsForWidth(tagW - 8, TYPE.caption)), {
 x: inch(x + 4),
 y: inch(baseY + 40),
 w: inch(tagW - 8),
 h: inch(Math.min(tagH, 40)),
 fontSize: TYPE.caption,
 color: col.muted,
 fontFace: ctx.font,
 align: "center",
 valign: "middle",
 margin: 0,
 });
 });
 }

 conclBar(
 slide,
 ctx,
 slot.left,
 slot.top + areaH + gap,
 slot.width,
 conclH,
 leadOf(ctx, hubCard.title),
 );
}

const MAP = {
 "\u6587\u672c\u8981\u70b9": layoutTextList,
 "\u5de6\u6587\u53f3\u56fe": layoutMediaSplit,
 "\u75db\u70b9\u5899": layoutPainWall,
 "\u6f14\u8fdb\u6b65\u9aa4": layoutEvolveSteps,
 "\u6e05\u5355\u4fa7\u680f": layoutActionsAside,
 "\u5bf9\u6bd4\u680f": layoutCompare,
 "\u4e09\u91cd\u6536\u76ca": layoutThreeBenefit,
 "\u56fe\u6587\u7279\u5199": layoutPhotoPair,
 "\u6570\u636e\u8868\u683c": layoutDataTable,
 "\u56fe\u6807\u52a0\u6587\u5b57": layoutCheckThreeCol,
 "\u6a2a\u5411\u6d41\u7a0b": layoutHFlow,
 "\u7eb5\u5411\u65f6\u95f4\u7ebf": layoutVTimeline,
 "\u77e9\u9635\u7f51\u683c": layoutMatrix,
 "\u5927\u53f7\u6570\u5b57": layoutKpi,
 "\u5f00\u5217\u6e05\u5355": layoutOpenList,
 "\u56db\u5217\u7ad6\u5361": layoutFourCol,
 "\u9648\u8ff0\u5e95\u6761": layoutStatementBar,
 "\u6a2a\u6761\u56fe": layoutHBar,
 "\u5de6\u58a8\u53f3\u5361": layoutInkThree,
 "\u4e3b\u89c6\u89c9\u56fe": layoutImageHero,
 "\u7cfb\u7edf\u56fe": layoutSystemHub,
};

/** 回归用：版式名 → 抽屉函数名（假 alias 时多名会撞同一 name） */
export function layoutDrawerKey(layoutMode) {
 const fn = MAP[layoutMode] || layoutTextList;
 return fn.name || "unknown";
}

export function drawLayout(slide, layoutMode, slot, items, ctx) {
 const fn = MAP[layoutMode] || layoutTextList;
 fn(slide, slot, items, ctx);
}
