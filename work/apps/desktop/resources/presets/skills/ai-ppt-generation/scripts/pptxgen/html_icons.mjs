/**
 * Fast HTML Lucide 风格线性图标（内联 SVG，不依赖 CDN）。
 * 仅供 html_backend / layouts(htmlIcons) 使用；pptx 路径不引用。
 */

/** @type {Record<string, string>} viewBox 0 0 24 24 的内部 markup */
export const LUCIDE_INNER = {
 check: '<path d="M20 6 9 17l-5-5"/>',
 x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
 layers:
 '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
 target:
 '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
 workflow:
 '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
 "bar-chart-3":
 '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
 shield: '<path d="M20 13c0 5-3.5 7.5-8 9.5-4.5-2-8-4.5-8-9.5V5l8-3 8 3z"/>',
 zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
 network:
 '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>',
 compass:
 '<path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/><circle cx="12" cy="12" r="10"/>',
 bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
 sparkles:
 '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
 users:
 '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 "file-text":
 '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
 "trending-up":
 '<path d="M16 7h6v6"/><path d="m22 7-8.5 8.5-5-5L2 17"/>',
 lightbulb:
 '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
 "check-circle":
 '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>',
 route:
 '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
 activity: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
};

const POOL = [
 "layers",
 "target",
 "workflow",
 "bar-chart-3",
 "shield",
 "zap",
 "network",
 "compass",
 "bookmark",
 "sparkles",
 "users",
 "file-text",
 "trending-up",
 "lightbulb",
 "route",
 "activity",
];

const KEYWORD_ICONS = [
 [/安全|风险|防护|盾|合规|权限/, "shield"],
 [/数据|指标|KPI|统计|报表|图表/, "bar-chart-3"],
 [/流程|步骤|编排|流水|链路/, "workflow"],
 [/目标|对齐|焦点|关键/, "target"],
 [/网络|协同|连接|互通|集成/, "network"],
 [/团队|用户|组织|人员|协作/, "users"],
 [/文档|材料|报告|提纲|知识/, "file-text"],
 [/增长|提升|趋势|加速|突破/, "trending-up"],
 [/创新|智能|AI|灵感|亮点/, "sparkles"],
 [/效率|性能|闪电|快速/, "zap"],
 [/路径|路线|迁移|演进/, "route"],
 [/监控|活跃|动态|运行/, "activity"],
 [/导航|方向|指南/, "compass"],
 [/收藏|标记|要点/, "bookmark"],
 [/分层|架构|层级|模块/, "layers"],
 [/思路|想法|方案/, "lightbulb"],
];

/**
 * @param {string|number} glyph
 * @param {{ title?: string, seq?: number }} [opt]
 */
export function pickLucideName(glyph, opt = {}) {
 const g = String(glyph ?? "");
 if (g === "\u2713" || g === "✓" || /^check$/i.test(g)) return "check";
 if (g === "\u2717" || g === "×" || g === "x" || g === "X") return "x";
 const title = String(opt.title || "");
 if (title) {
 for (const [re, name] of KEYWORD_ICONS) {
 if (re.test(title)) return name;
 }
 }
 const n = parseInt(g.replace(/^0+/, "") || "0", 10);
 if (Number.isFinite(n) && n > 0) return POOL[(n - 1) % POOL.length];
 const seq = Number(opt.seq) || 0;
 return POOL[seq % POOL.length];
}

/**
 * @param {string} name
 * @param {{ color?: string, size?: number }} [opt]
 */
export function lucideSvg(name, opt = {}) {
 const inner = LUCIDE_INNER[name] || LUCIDE_INNER.layers;
 const size = Math.max(12, Number(opt.size) || 22);
 const color = opt.color || "currentColor";
 return (
 `<svg class="lucide" data-lucide="${name}" width="${size}" height="${size}" ` +
 `viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" ` +
 `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
 );
}
