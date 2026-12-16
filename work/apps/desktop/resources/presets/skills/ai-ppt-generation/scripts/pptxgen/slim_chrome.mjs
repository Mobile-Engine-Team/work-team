/**
 * 快速档壳层：几何只读 themes/shell_geometry.json（六模板壳 HTML 实测）。
 * 画布 1280×720；内容槽 = shell.slot（默认 top132/h548）；页码 = shell.page_no（无底栏横框）。
 */
import { TYPE, brandColors } from "./recipes.mjs";

const PX = 1 / 96;
export function inch(px) {
 return px * PX;
}

/** 画布设计高度（与 themes / SPEC 一致） */
export const LEGACY_H = 720;

export function canvasOf(geom) {
 const w = Number(geom?.canvas?.width) || 1280;
 const h = Number(geom?.canvas?.height) || 720;
 return { width: w, height: h };
}

/** 垂直比例：设计稿 720 → 当前画布（同高时为 1） */
export function syOf(geom) {
 return canvasOf(geom).height / LEGACY_H;
}

/**
 * 内容槽：权威来自 shell.slot。
 * 缺省回退：48,132,1184×548（页题 top48 + 顶栏呼吸，槽底 680；无 mist 底栏）。
 */
export function slotFromGeom(geom) {
 const slot = geom?.shell?.slot || {};
 return {
 left: Number(slot.left) || 48,
 top: Number(slot.top) || 132,
 width: Number(slot.width) || 1184,
 height: Number(slot.height) || 548,
 };
}

/** @deprecated 固定槽；新代码用 slotFromGeom(geom) */
export const FAST_SLOT = {
 left: 48,
 top: 132,
 width: 1184,
 height: 548,
};

/**
 * 底图：原生 1280×720，与画布同高时铺满（无 letterbox）。
 * opacity≈1 时优先 ``slide.background``（：底图即整页背景，非白底上叠图）；
 * 半透明浅洗（beta）仍用 addImage + transparency，需调用方先铺白底。
 */
export function addCanvasBg(slide, absPath, geom, { opacity = 1, assetH = LEGACY_H } = {}) {
 if (!absPath) return;
 const { width: W, height: H } = canvasOf(geom);
 const op = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1;
 if (op >= 0.98) {
 //: targetSlide.background = { path } —— 唯一整页底，无白底夹层
 slide.background = { path: absPath };
 return;
 }
 const h = Math.min(assetH, H);
 const y = Math.max(0, (H - h) / 2);
 slide.addImage({
 path: absPath,
 x: 0,
 y: inch(y),
 w: inch(W),
 h: inch(h),
 transparency: Math.round((1 - op) * 100),
 });
}

function fillCanvas(slide, pptx, geom, color) {
 const { width: W, height: H } = canvasOf(geom);
 slide.addShape(pptx.ShapeType.rect, {
 x: 0,
 y: 0,
 w: inch(W),
 h: inch(H),
 fill: { color },
 line: { color },
 });
}

/** 解析 shell.title.color（#hex / var(--main|ink|muted)）→ PptxGen 六位色 */
export function resolveShellTitleColor(raw, primary) {
 const C = brandColors(primary);
 const s = String(raw || "").trim();
 if (!s) return C.primary;
 if (/^#?[0-9a-fA-F]{6}$/.test(s)) return s.replace(/^#/, "").toUpperCase();
 if (/^#?[0-9a-fA-F]{3}$/.test(s)) {
 const h = s.replace(/^#/, "");
 return `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toUpperCase();
 }
 if (/main|primary/i.test(s)) return C.primary;
 if (/ink|text/i.test(s)) return C.text;
 if (/muted|sub/i.test(s)) return C.muted;
 if (/white|#fff/i.test(s)) return C.white;
 return C.primary;
}

/**
 * 标题带：对齐 shell.title（默认 top≈48）。
 * 章标底边 → 页题顶边固定 10px；页题底边 → 槽顶 ≥12px，禁止叠压/顶栏贴边。
 * 色跟 shell.title.color（cmext 白字；tech/simple 主色）。
 */
export function addFastHeader(
 slide,
 pptx,
 title,
 chapterTag,
 font,
 primary,
 geom,
 { titleMarkPath = null } = {},
) {
 const C = brandColors(primary);
 const shellTitle = geom?.shell?.title || {};
 const slotTop = Number(geom?.shell?.slot?.top) || 132;
 const titleLeft = Number(shellTitle.left) || 68;
 const titleSize = Number(shellTitle.font_size) || 28;
 const rawTop = Number(shellTitle.top) || 48;
 const titleH = Math.max(34, titleSize + 6);
 const titleColor = resolveShellTitleColor(shellTitle.color, primary);
 const onDark = titleColor.toUpperCase() === "FFFFFF";
 // 页题不得侵入槽区（底边至少离槽顶 12px），也不得贴顶（≥36）
 const titleTop = Math.min(
 Math.max(rawTop, 36),
 Math.max(36, slotTop - titleH - 12),
 );
 const tag = String(chapterTag || "").trim();
 const tagH = 16;
 const tagGap = 10; // 章标底边 → 页题顶边
 if (tag) {
 const tagY = Math.max(10, titleTop - tagH - tagGap);
 slide.addText(tag, {
 x: inch(titleLeft),
 y: inch(tagY),
 w: inch(1000),
 h: inch(tagH),
 fontSize: TYPE.footer,
 bold: true,
 color: onDark ? C.white : C.accent,
 fontFace: font,
 margin: 0,
 });
 }
 // tech 等：页题左侧胶囊/角标（原烤在 content.png；快速档实色底后改独立小图）
 if (titleMarkPath) {
 const mark = geom?.shell?.title_mark || {};
 const mw = Number(mark.width) || 56;
 const mh = Number(mark.height) || 40;
 const mx = Number(mark.left) || Math.max(24, titleLeft - mw - 20);
 const my = titleTop + Math.max(0, (titleH - mh) / 2);
 slide.addImage({
 path: titleMarkPath,
 x: inch(mx),
 y: inch(my),
 w: inch(mw),
 h: inch(mh),
 });
 }
 // 六模板页题左侧短竖线已取消；beta 保留左侧指向三角（对标聚智页题）
 if (String(geom?.id || "") === "beta" && pptx?.ShapeType?.triangle) {
 slide.addShape(pptx.ShapeType.triangle, {
 x: inch(40),
 y: inch(titleTop + Math.max(0, (titleH - 44) / 2)),
 w: inch(52),
 h: inch(44),
 fill: { color: C.primary },
 line: { color: C.primary },
 rotate: 90,
 });
 }
 // 单行页题：
 const titleFs = Math.min(TYPE.header + 2, Math.max(TYPE.header, Math.round(titleSize * 0.65) || TYPE.header));
 const titleMax = Math.max(18, Math.floor(1080 / (titleFs * (96 / 72) * 0.95)) - 1);
 let titleText = String(title || "").trim() || " ";
 if (titleText.length > titleMax) {
 titleText = `${titleText.slice(0, titleMax - 1)}…`;
 }
 slide.addText(titleText, {
 x: inch(titleLeft),
 y: inch(titleTop),
 w: inch(1080),
 h: inch(titleH),
 fontSize: titleFs,
 bold: true,
 color: titleColor,
 fontFace: font,
 margin: 0,
 valign: "middle",
 wrap: false,
 });
}

export function addFastFooter(slide, pptx, pageIndex, totalPages, font, primary, geom) {
 const C = brandColors(primary);
 const { width: W, height: H } = canvasOf(geom);
 const pageNo = geom?.shell?.page_no || {};
 const right = Number(pageNo.right) || 48;
 const top = Number(pageNo.top) || Math.round(H - 32);
 const fontSize = Number(pageNo.font_size) || TYPE.footer;
 const label =
 totalPages > 0
 ? `${String(pageIndex).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`
 : String(pageIndex).padStart(2, "0");
 const boxW = 176;
 slide.addText(label, {
 x: inch(W - right - boxW),
 y: inch(top),
 w: inch(boxW),
 h: inch(22),
 fontSize,
 color: C.muted,
 fontFace: font,
 align: "right",
 margin: 0,
 });
}

export function paintFastContentChrome(
 slide,
 pptx,
 { title, lead, chapterTag, pageIndex, totalPages = 0, font, primary, contentBg, geom },
) {
 const C = brandColors(primary);
 const g = geom || { canvas: { width: 1280, height: 720 } };
 // 有 content_bg 则铺图；否则用主题 panel（封面浅色）实底——公众版不复用旧六模板底图。
 const rawOp = Number(g?.shell?.bg_opacity);
 const bgOp = Number.isFinite(rawOp) ? Math.min(1, Math.max(0, rawOp)) : 1;
 const panelRaw = String(g?.colors?.panel || "").replace(/^#/, "");
 const panelFill = /^[0-9a-fA-F]{6}$/i.test(panelRaw) ? panelRaw.toUpperCase() : C.white;
 if (contentBg && bgOp >= 0.98) {
 addCanvasBg(slide, contentBg, g, { opacity: 1, assetH: LEGACY_H });
 } else if (contentBg && bgOp > 0.02) {
 fillCanvas(slide, pptx, g, panelFill);
 addCanvasBg(slide, contentBg, g, { opacity: bgOp, assetH: LEGACY_H });
 } else {
 fillCanvas(slide, pptx, g, panelFill);
 }
 addFastHeader(slide, pptx, title, chapterTag || lead, font, primary, g);
 addFastFooter(slide, pptx, pageIndex, totalPages, font, primary, g);
}

/**
 * 目录页：左栏/列表坐标按 720 稿（sy=1 时原样）。
 * 左栏铺该模板主色，左栏文字为白。
 */
export function paintFastContentsPage(
 slide,
 pptx,
 { chapters, deckTitle, font, pageIndex, totalPages = 0, primary, geom, skipFill = false, usePanel = false },
) {
 const C = brandColors(primary);
 const g = geom || { canvas: { width: 1280, height: 720 } };
 const { width: W, height: H } = canvasOf(g);
 const sy = syOf(g);
 const y = (v) => v * sy;
 // skipFill：已叠 toc 底图时不再铺底/左栏。
 // usePanel：右区/整底用主题 panel；左栏仍按 teleagent 主色栏放「目 录 / CONTENTS / 横线」。
 const rail = !skipFill;
 const panelRaw = String(g?.colors?.panel || "").replace(/^#/, "");
 const panelFill = /^[0-9a-fA-F]{6}$/i.test(panelRaw) ? panelRaw.toUpperCase() : C.white;

 if (!skipFill) {
 fillCanvas(slide, pptx, g, usePanel ? panelFill : C.white);
 }
 if (rail) {
 // teleagent：左栏约 320 宽；上块「目 录 → CONTENTS → 短横线」紧挨，题名靠栏底
 slide.addShape(pptx.ShapeType.rect, {
 x: 0,
 y: 0,
 w: inch(320),
 h: inch(H),
 fill: { color: C.primary },
 line: { color: C.primary },
 });
 }
 const headColor = rail ? C.white : C.text;
 const headX = rail ? 56 : 64;
 // 左上标题块：三件套同一左缘，行距紧凑（避免 CONTENTS 与横线脱节）
 slide.addText("目 录", {
 x: inch(headX),
 y: inch(y(rail ? 120 : 48)),
 w: inch(rail ? 220 : 400),
 h: inch(y(rail ? 52 : 72)),
 fontSize: rail ? 40 : 40,
 bold: true,
 color: headColor,
 fontFace: font,
 margin: 0,
 valign: "middle",
 });
 slide.addText("CONTENTS", {
 x: inch(rail ? 56 : 64),
 y: inch(y(rail ? 178 : 108)),
 w: inch(220),
 h: inch(y(rail ? 22 : 28)),
 fontSize: rail ? 13 : 15,
 color: rail ? C.white : C.primary,
 fontFace: font,
 margin: 0,
 valign: "middle",
 charSpacing: rail ? 6 : 0,
 });
 if (rail) {
 slide.addShape(pptx.ShapeType.rect, {
 x: inch(56),
 y: inch(y(212)),
 w: inch(52),
 h: inch(4),
 fill: { color: C.white },
 line: { color: C.white },
 });
 slide.addText(String(deckTitle || "").trim().slice(0, 28) || " ", {
 x: inch(56),
 y: inch(y(560)),
 w: inch(240),
 h: inch(y(48)),
 fontSize: 13,
 color: C.white,
 fontFace: font,
 margin: 0,
 });
 } else {
 slide.addShape(pptx.ShapeType.rect, {
 x: inch(64),
 y: inch(y(148)),
 w: inch(64),
 h: inch(4),
 fill: { color: C.primary },
 line: { color: C.primary },
 });
 }

 const items = (chapters || []).slice(0, 8);
 const n = Math.max(items.length, 1);
 const listTop = y(rail ? 100 : 180);
 const listBottom = y(660);
 const rowPitch = (listBottom - listTop) / n;
 const numX = rail ? 360 : (g.id === "biz" ? 240 : 64);
 const titleX = rail ? 430 : (g.id === "biz" ? 330 : 160);
 const titleW = rail ? 780 : (g.id === "biz" ? 860 : 1000);

 items.forEach((ch, i) => {
 const yy = listTop + i * rowPitch;
 const rowInner = Math.min(y(92), rowPitch - 8);
 slide.addText(String(i + 1).padStart(2, "0"), {
 x: inch(numX),
 y: inch(yy),
 w: inch(70),
 h: inch(40),
 fontSize: 26,
 bold: true,
 color: C.accent,
 fontFace: font,
 margin: 0,
 });
 slide.addText(String(ch.title || "").trim() || `第 ${i + 1} 项`, {
 x: inch(titleX),
 y: inch(yy),
 w: inch(titleW),
 h: inch(36),
 fontSize: 20,
 bold: true,
 color: C.text,
 fontFace: font,
 margin: 0,
 });
 const lead = String(ch.lead || "").trim();
 if (lead) {
 slide.addText(lead.slice(0, 42), {
 x: inch(titleX),
 y: inch(yy + 40),
 w: inch(titleW),
 h: inch(28),
 fontSize: 14,
 color: C.muted,
 fontFace: font,
 margin: 0,
 });
 }
 if (i < items.length - 1) {
 slide.addShape(pptx.ShapeType.rect, {
 x: inch(numX),
 y: inch(yy + rowInner),
 w: inch(rail ? 762 : titleW + 70),
 h: inch(1),
 fill: { color: C.border },
 line: { color: C.border },
 });
 }
 });

 addFastFooter(slide, pptx, pageIndex, totalPages, font, primary, g);
}

export function paintFastLitToc(slide, pptx, opts) {
 paintFastContentsPage(slide, pptx, opts);
}
