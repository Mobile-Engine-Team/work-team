/**
 * Fast HTML 几何信息图（Swiss P14 Loop / P17 System）。
 * SVG 只画几何，标签由 layouts 用 HTML/文本写在外侧。
 */

function esc(s) {
 return String(s ?? "")
 .replace(/&/g, "&amp;")
 .replace(/</g, "&lt;")
 .replace(/>/g, "&gt;")
 .replace(/"/g, "&quot;");
}

/**
 * 闭环圆环 SVG（右栏）。nodes = 步骤短标签（图内不写字，仅作 data 属性）。
 * @param {{ w: number, h: number, color: string, accent?: string, n?: number }} opt
 */
export function loopDiagramSvg(opt) {
 const w = Math.max(200, Number(opt.w) || 420);
 const h = Math.max(200, Number(opt.h) || 420);
 const color = opt.color || "#0070C0";
 const accent = opt.accent || color;
 const n = Math.min(5, Math.max(3, Number(opt.n) || 4));
 const cx = w / 2;
 const cy = h / 2;
 const r = Math.min(w, h) * 0.34;
 const stroke = Math.max(3, Math.round(r * 0.06));
 const nodes = [];
 for (let i = 0; i < n; i++) {
 const a = (-Math.PI / 2) + (i * 2 * Math.PI) / n;
 const x = cx + r * Math.cos(a);
 const y = cy + r * Math.sin(a);
 // 节点只画几何块；步骤序号/文案在 layouts 左侧 HTML 写
 nodes.push(
 `<rect x="${(x - 14).toFixed(1)}" y="${(y - 14).toFixed(1)}" width="28" height="28" rx="2" fill="#EEF4FB" stroke="${esc(color)}" stroke-width="1.5"/>`,
 );
 }
 // 约定：可见中文标签在 HTML 层；环心只放英文几何锚点 LOOP
 return (
 `<svg class="loop-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">` +
 `<circle cx="${cx}" cy="${cy}" r="${r}" stroke="${esc(accent)}" stroke-width="${stroke}" stroke-dasharray="${(2 * Math.PI * r * 0.92).toFixed(1)} ${(2 * Math.PI * r * 0.08).toFixed(1)}" opacity="0.85"/>` +
 `<circle cx="${cx}" cy="${cy}" r="${r * 0.62}" stroke="${esc(color)}" stroke-width="1.25" opacity="0.35"/>` +
 `<text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="${Math.round(r * 0.42)}" font-family="Arial,sans-serif" font-weight="800" fill="${esc(color)}" opacity="0.2">LOOP</text>` +
 nodes.join("") +
 `</svg>`
 );
}

/**
 * 三层同心圆系统图 SVG（右栏）。
 * @param {{ w: number, h: number, color: string }} opt
 */
export function systemDiagramSvg(opt) {
 const w = Math.max(220, Number(opt.w) || 440);
 const h = Math.max(220, Number(opt.h) || 440);
 const color = opt.color || "#0070C0";
 const cx = w / 2;
 const cy = h / 2;
 const rOuter = Math.min(w, h) * 0.42;
 const rMid = rOuter * 0.68;
 const rCore = rOuter * 0.36;
 return (
 `<svg class="sys-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">` +
 `<circle cx="${cx}" cy="${cy}" r="${rOuter}" stroke="${esc(color)}" stroke-width="1.5" opacity="0.35"/>` +
 `<circle cx="${cx}" cy="${cy}" r="${rMid}" stroke="${esc(color)}" stroke-width="2" opacity="0.55"/>` +
 `<circle cx="${cx}" cy="${cy}" r="${rCore}" fill="${esc(color)}" opacity="0.12" stroke="${esc(color)}" stroke-width="2.5"/>` +
 `<circle cx="${cx}" cy="${cy}" r="6" fill="${esc(color)}"/>` +
 // 外引线（标签在布局 HTML 层）
 `<line x1="${cx + rCore}" y1="${cy}" x2="${cx + rOuter + 8}" y2="${cy - rOuter * 0.55}" stroke="${esc(color)}" stroke-width="1.2" opacity="0.5"/>` +
 `<line x1="${cx}" y1="${cy - rMid}" x2="${cx - rOuter * 0.15}" y2="${cy - rOuter - 4}" stroke="${esc(color)}" stroke-width="1.2" opacity="0.5"/>` +
 `<line x1="${cx - rMid * 0.7}" y1="${cy + rMid * 0.7}" x2="${cx - rOuter - 4}" y2="${cy + rOuter * 0.55}" stroke="${esc(color)}" stroke-width="1.2" opacity="0.5"/>` +
 `</svg>`
 );
}
