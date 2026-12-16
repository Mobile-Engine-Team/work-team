/**
 * PptxGenJS 兼容的 HTML 后端：复用 layouts.mjs / slim_chrome 的 addShape/addText/addImage/addTable。
 * 供快速档 `--delivery html`（六模板）构图；不改 pptx 导出路径。
 * 图标：Lucide（vendor 或 CDN）`<i data-lucide>`；信息图：addRawHtml 几何 SVG。
 * 不改封面/尾页/内容底图。
 */
import fs from "node:fs";
import path from "node:path";
import { pickLucideName } from "./html_icons.mjs";

const PX = 96;

function toPx(v) {
 return Math.round(Number(v || 0) * PX * 1000) / 1000;
}

function hexColor(c) {
 if (c == null) return "#000000";
 const s = String(c).trim();
 if (!s) return "#000000";
 if (s.startsWith("#")) return s.length === 4
 ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
 : s;
 if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s}`;
 if (/^[0-9a-fA-F]{3}$/.test(s)) return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
 return s;
}

function esc(s) {
 return String(s ?? "")
 .replace(/&/g, "&amp;")
 .replace(/</g, "&lt;")
 .replace(/>/g, "&gt;")
 .replace(/"/g, "&quot;");
}

function shadowCss(shadow) {
 if (!shadow || typeof shadow !== "object") return "";
 const blur = Number(shadow.blur) || 8;
 const off = Number(shadow.offset) || 4;
 const op = Number(shadow.opacity);
 const a = Number.isFinite(op) ? op : 0.12;
 const col = hexColor(shadow.color || "0070C0");
 // approximate rgba from hex
 const h = col.replace("#", "");
 const r = parseInt(h.slice(0, 2), 16) || 0;
 const g = parseInt(h.slice(2, 4), 16) || 0;
 const b = parseInt(h.slice(4, 6), 16) || 0;
 return `box-shadow:${off}px ${off}px ${blur}px rgba(${r},${g},${b},${a});`;
}

export const ShapeType = {
 rect: "rect",
 roundRect: "roundRect",
 ellipse: "ellipse",
 line: "line",
 triangle: "triangle",
 rightArrow: "rightArrow",
};

export class HtmlSlide {
 constructor(width = 1280, height = 720) {
 this.width = width;
 this.height = height;
 this.els = [];
 this._background = null;
 }

 set background(v) {
 this._background = v;
 }

 get background() {
 return this._background;
 }

 addShape(type, opts = {}) {
 this.els.push({ kind: "shape", type, opts });
 }

 addText(text, opts = {}) {
 this.els.push({ kind: "text", text, opts });
 }

 addImage(opts = {}) {
 this.els.push({ kind: "img", opts });
 }

 /**
 * HTML-only：Lucide 线性图标（`<i data-lucide>`）。
 * pptx 路径无此方法，layouts.iconSeat 会回退到字形环。
 */
 addIcon(opts = {}) {
 this.els.push({ kind: "icon", opts });
 }

 /**
 * HTML-only：绝对定位原始 HTML（几何 SVG 信息图等）。pptx 无此方法。
 */
 addRawHtml(opts = {}) {
 this.els.push({ kind: "raw", opts });
 }

 /**
 * PptxGenJS addTable 兼容：rows 为二维 cell 对象，opts 含 x/y/w/h/colW。
 */
 addTable(rows, opts = {}) {
 this.els.push({ kind: "table", rows, opts });
 }
}

export class HtmlPptx {
 constructor() {
 this.slides = [];
 this.ShapeType = ShapeType;
 this.author = "";
 this.layout = "";
 this._layout = { width: 1280 / 96, height: 720 / 96 };
 }

 defineLayout({ name, width, height }) {
 this._layout = { name, width, height };
 this.layout = name;
 }

 addSlide() {
 const w = Math.round((this._layout.width || 13.333) * 96);
 const h = Math.round((this._layout.height || 7.5) * 96);
 const s = new HtmlSlide(w, h);
 this.slides.push(s);
 return s;
 }

 async writeFile() {
 /* no-op; caller serializes slides */
 }
}

/**
 * @param {HtmlSlide} slide
 * @param {{ outDir: string, projectRoot: string, skillRoot: string, title?: string }} ctx
 */
export function slideToHtml(slide, ctx) {
 const { outDir, projectRoot, skillRoot } = ctx;
 const parts = [];

 let bgCss = "background:#fff";
 if (slide._background?.path) {
 const src = assetHref(slide._background.path, outDir, projectRoot, skillRoot);
 bgCss = `background:#fff url('${esc(src)}') center / cover no-repeat`;
 }

 let needLucide = false;
 for (const el of slide.els) {
 if (el.kind === "shape") parts.push(renderShape(el.type, el.opts));
 else if (el.kind === "text") parts.push(renderText(el.text, el.opts));
 else if (el.kind === "img") parts.push(renderImg(el.opts, outDir, projectRoot, skillRoot));
 else if (el.kind === "table") parts.push(renderTable(el.rows, el.opts));
 else if (el.kind === "icon") {
 needLucide = true;
 parts.push(renderIcon(el.opts));
 } else if (el.kind === "raw") parts.push(renderRaw(el.opts));
 }

 const lucideSrc = resolveLucideSrc(outDir, projectRoot, skillRoot);
 const lucideBoot = needLucide
 ? `\n<script src="${esc(lucideSrc)}"></script>\n<script>try{lucide.createIcons()}catch(e){}</script>`
 : "";

 return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(ctx.title || "slide")}</title>
<style>
html,body{margin:0;width:${slide.width}px;height:${slide.height}px;overflow:hidden}
.slide{position:relative;width:${slide.width}px;height:${slide.height}px;overflow:hidden;${bgCss};font-family:"Microsoft YaHei","PingFang SC",sans-serif}
.el{position:absolute;box-sizing:border-box}
.icon-seat{display:flex;align-items:center;justify-content:center;pointer-events:none}
.icon-seat i[data-lucide],.icon-seat .lucide{width:1em;height:1em;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;display:block;flex-shrink:0}
.loop-svg,.sys-svg{display:block}
</style></head><body><div class="slide">${parts.join("")}</div>${lucideBoot}</body></html>`;
}

function resolveLucideSrc(outDir, projectRoot, skillRoot) {
 const vendor = path.join(skillRoot, "assets", "vendor", "lucide.min.js");
 if (fs.existsSync(vendor)) {
 const assetDir = path.join(outDir, "_assets");
 fs.mkdirSync(assetDir, { recursive: true });
 const dest = path.join(assetDir, "lucide.min.js");
 if (!fs.existsSync(dest)) {
 try {
 fs.copyFileSync(vendor, dest);
 } catch {
 /* ignore */
 }
 }
 if (fs.existsSync(dest)) return "_assets/lucide.min.js";
 }
 // template：CDN 兜底
 return "https://unpkg.com/lucide@0.468.0/dist/umd/lucide.min.js";
}

function assetHref(absPath, outDir, projectRoot, skillRoot) {
 if (!absPath) return "";
 const abs = path.resolve(absPath);
 const norm = (p) => path.resolve(p);

 // 技能包 assets：优先工程内已拷贝副本；否则落入 html_output/_assets
 const skillAssets = path.join(norm(skillRoot), "assets");
 if (abs.toLowerCase().startsWith(skillAssets.toLowerCase())) {
 const relAsset = path.relative(skillAssets, abs).split(path.sep).join("/");
 const local = path.join(norm(projectRoot), "assets", relAsset);
 if (fs.existsSync(local)) {
 return path.relative(outDir, local).split(path.sep).join("/");
 }
 const assetDir = path.join(outDir, "_assets");
 fs.mkdirSync(assetDir, { recursive: true });
 const destName = relAsset.replace(/[\\/]/g, "__");
 const dest = path.join(assetDir, destName);
 if (!fs.existsSync(dest)) {
 try {
 fs.copyFileSync(abs, dest);
 } catch {
 /* ignore */
 }
 }
 if (fs.existsSync(dest)) return `_assets/${destName}`;
 }

 // 工程内路径（images / .temp）
 if (abs.toLowerCase().startsWith(norm(projectRoot).toLowerCase())) {
 return path.relative(outDir, abs).split(path.sep).join("/");
 }

 // Fallback: copy into outDir/_assets
 const assetDir = path.join(outDir, "_assets");
 fs.mkdirSync(assetDir, { recursive: true });
 const name = path.basename(abs);
 const dest = path.join(assetDir, name);
 if (!fs.existsSync(dest)) {
 try {
 fs.copyFileSync(abs, dest);
 } catch {
 /* ignore */
 }
 }
 return `_assets/${name}`;
}

function box(opts) {
 const x = toPx(opts.x);
 const y = toPx(opts.y);
 const w = toPx(opts.w);
 const h = toPx(opts.h);
 return { x, y, w, h };
}

function renderShape(type, opts) {
 const { x, y, w, h } = box(opts);
 const fill = hexColor(opts.fill?.color || "FFFFFF");
 const line = opts.line?.color ? hexColor(opts.line.color) : fill;
 const lineW = opts.line?.pt != null ? Number(opts.line.pt) : opts.line?.color ? 1 : 0;
 const radius =
 type === "ellipse"
 ? Math.max(w, h)
 : type === "roundRect"
 ? toPx(opts.rectRadius != null ? opts.rectRadius : 0.1)
 : 0;
 const sh = shadowCss(opts.shadow);
 const rot = opts.rotate ? `transform:rotate(${opts.rotate}deg);transform-origin:center;` : "";

 if (type === "rightArrow") {
 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${rot}">
<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polygon points="0,${h * 0.25} ${w * 0.62},${h * 0.25} ${w * 0.62},0 ${w},${h / 2} ${w * 0.62},${h} ${w * 0.62},${h * 0.75} 0,${h * 0.75}" fill="${fill}"/></svg></div>`;
 }
 if (type === "triangle") {
 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${rot}">
<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polygon points="0,0 0,${h} ${w},${h / 2}" fill="${fill}"/></svg></div>`;
 }
 if (type === "line") {
 return `<div class="el" style="left:${x}px;top:${y}px;width:${Math.max(w, 1)}px;height:${Math.max(h, 1)}px;background:${line};"></div>`;
 }
 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${fill};border:${lineW}px solid ${line};border-radius:${radius}px;${sh}${rot}"></div>`;
}

function renderText(text, opts) {
 const { x, y, w, h } = box(opts);
 const fs = Number(opts.fontSize) || 14;
 // pt → css px at 96dpi
 const fontPx = Math.round(fs * (96 / 72) * 10) / 10;
 const color = hexColor(opts.color || "24303E");
 const bold = opts.bold ? "font-weight:700;" : "font-weight:400;";
 const align = opts.align || "left";
 const valign = opts.valign || "top";
 const wrap = opts.wrap === false ? "nowrap" : "normal";
 const lh = opts.lineSpacingMultiple != null ? opts.lineSpacingMultiple : 1.35;
 const font = opts.fontFace || "Microsoft YaHei";
 const justify =
 valign === "middle" ? "center" : valign === "bottom" ? "flex-end" : "flex-start";
 const overflow = opts.wrap === false ? "hidden;text-overflow:ellipsis" : "hidden";
 const body = esc(typeof text === "string" ? text : flattenText(text));
 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;display:flex;align-items:${justify};justify-content:${align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start"};overflow:${overflow}">
<div style="width:100%;font-size:${fontPx}px;line-height:${lh};color:${color};${bold}font-family:${esc(font)},sans-serif;text-align:${align};white-space:${wrap};overflow:${overflow}">${body}</div></div>`;
}

function flattenText(text) {
 if (Array.isArray(text)) {
 return text
 .map((t) => (typeof t === "object" && t && t.text != null ? t.text : String(t)))
 .join("");
 }
 return String(text ?? "");
}

function renderImg(opts, outDir, projectRoot, skillRoot) {
 const { x, y, w, h } = box(opts);
 const src = assetHref(opts.path, outDir, projectRoot, skillRoot);
 const transparency = Number(opts.transparency) || 0;
 const op = Math.max(0, Math.min(1, 1 - transparency / 100));
 return `<img class="el" src="${esc(src)}" alt="" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;object-fit:contain;opacity:${op};display:block"/>`;
}

function renderIcon(opts) {
 const { x, y, w, h } = box(opts);
 const name = pickLucideName(opts.glyph, {
 title: opts.title,
 seq: opts.seq,
 });
 const color = hexColor(opts.color || "0070C0");
 const iconSize = Number(opts.iconSize) || Math.round(Math.min(w, h) * 0.5);
 // `<i data-lucide>` + createIcons
 return (
 `<div class="el icon-seat" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;color:${color};font-size:${iconSize}px">` +
 `<i data-lucide="${esc(name)}" style="width:${iconSize}px;height:${iconSize}px"></i></div>`
 );
}

function renderRaw(opts) {
 const { x, y, w, h } = box(opts);
 const html = String(opts.html || "");
 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;overflow:hidden">${html}</div>`;
}

function renderTable(rows, opts) {
 const { x, y, w, h } = box(opts);
 const colW = Array.isArray(opts.colW)
 ? opts.colW.map((c) => toPx(c))
 : null;
 const fontFace = opts.fontFace || "Microsoft YaHei";
 const baseFs = Number(opts.fontSize) || 14;
 const basePx = Math.round(baseFs * (96 / 72) * 10) / 10;
 const border = Array.isArray(opts.border) && opts.border[0]
 ? opts.border[0]
 : { pt: 0.5, color: "D5E0EC" };
 const borderCss = `${Number(border.pt) || 0.5}px solid ${hexColor(border.color)}`;

 const trs = (rows || []).map((row) => {
 const cells = (Array.isArray(row) ? row : [row]).map((cell, j) => {
 const text = typeof cell === "object" && cell ? cell.text : cell;
 const o = (typeof cell === "object" && cell && cell.options) || {};
 const bg = o.fill?.color ? hexColor(o.fill.color) : "transparent";
 const color = hexColor(o.color || "24303E");
 const bold = o.bold ? "font-weight:700;" : "";
 const fs = o.fontSize != null
 ? Math.round(Number(o.fontSize) * (96 / 72) * 10) / 10
 : basePx;
 const width = colW && colW[j] != null ? `width:${colW[j]}px;` : "";
 return `<td style="padding:8px 10px;border:${borderCss};background:${bg};color:${color};font-size:${fs}px;${bold}${width}vertical-align:middle">${esc(text)}</td>`;
 });
 return `<tr>${cells.join("")}</tr>`;
 });

 return `<div class="el" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;overflow:hidden">
<table style="width:100%;height:100%;border-collapse:collapse;table-layout:fixed;font-family:${esc(fontFace)},sans-serif;font-size:${basePx}px">${trs.join("")}</table></div>`;
}
