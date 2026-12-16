/**
 * 快速档版式 + 六模板品牌色。
 * 字号、正文 14–15、卡题 ~15、页题 ~23。
 */

export const METRICS = {
 Sharp: { card: 4, tag: 0, frame: 0, pad: 16, gap: 19, radius: 38 },
 Soft: { card: 13, tag: 6, frame: 10, pad: 22, gap: 24, radius: 54 },
 Rounded: { card: 26, tag: 13, frame: 19, pad: 32, gap: 41, radius: 77 },
 Pill: { card: 38, tag: 18, frame: 32, pad: 40, gap: 51, radius: 96 },
};

/** @deprecated */
export const MIST = ["EEF4FB", "E8F0FE", "D4E4FC"];
export const INK = "24303E";
export const SUB = "5D6B7A";

/**
 * 快速档字号（pt）· 对标快速档 层级。
 * 页码/章标 ~10 · 说明/caption ~10–12 · 正文 14 · 卡题 15 · 页题 23 · 封面 40。
 * 正文不低于 14（过小会「行高挤、框内空」）；caption/footer 允许 10。
 */
export const TYPE = {
 cover: 40,
 coverSub: 15,
 tocTitle: 34,
 tocNum: 23,
 tocItem: 15,
 tocDesc: 12,
 tag: 10,
 header: 23,
 cardTitle: 15,
 body: 14,
 caption: 10,
 footer: 10,
 badge: 12,
 kpi: 32,
 banner: 14,
 stepLabel: 12,
 stepTitle: 20,
 concl: 14,
};

/** 封面主标题优先衬线（缺字库时 PPT 回退到系统默认） */
export const COVER_FONT = "Noto Serif SC";

/** 行高`--lh-body:1.6`（PptxGen 用 lineSpacingMultiple） */
export const LH = {
 body: 1.6,
 title: 1.3,
 tight: 1,
};

/** 正文 addText 默认选项（行高 1.6） */
export function bodyTextOpts(extra = {}) {
 return {
 lineSpacingMultiple: LH.body,
 margin: 0,
 ...extra,
 };
}

/**
 * 四级阴影`--shadow-sm/md/lg/xl`
 *（透明度 8%/12%/15%/20%，颜色通道跟主色）
 */
export const SHADOW_LEVELS = {
 sm: { blur: 4, offset: 1, opacity: 0.08 },
 md: { blur: 12, offset: 4, opacity: 0.12 },
 lg: { blur: 24, offset: 8, opacity: 0.15 },
 xl: { blur: 32, offset: 12, opacity: 0.2 },
};

export function shadowOf(primaryHex, level = "md") {
 const L = SHADOW_LEVELS[level] || SHADOW_LEVELS.md;
 return {
 type: "outer",
 color: hex(primaryHex) || FALLBACK_PALETTE.primary,
 blur: L.blur,
 offset: L.offset,
 opacity: L.opacity,
 };
}

/** 缺主色时的回退色板 + 语义色（痛点橙 / 成果绿 / 深色栏） */
export const FALLBACK_PALETTE = {
 primary: "1B4F8A",
 deep: "0E2E52",
 accent: "3E8FD6",
 light: "4A90E2",
 cardBg: "EEF4FB",
 cardBg2: "E8F0FE",
 white: "FFFFFF",
 text: "24303E",
 muted: "5D6B7A",
 border: "D5E0EC",
 bodyOnSolid: "E3ECF6",
 bgSecondary: "F5F7FA",
 warn: "D97B29",
 warnBg: "FDF3E7",
 success: "2E8B6E",
 successBg: "E9F5F0",
 lightBlue: "C7D5E5",
};

export function hex(color) {
 return String(color || "").replace(/^#/, "").toUpperCase();
}

export function mixLight(primaryHex, pct = 55) {
 const p = hex(primaryHex);
 const r = parseInt(p.slice(0, 2), 16);
 const g = parseInt(p.slice(2, 4), 16);
 const b = parseInt(p.slice(4, 6), 16);
 const t = pct / 100;
 const mix = (c) => Math.round(c + (255 - c) * t);
 return [mix(r), mix(g), mix(b)]
 .map((n) => n.toString(16).padStart(2, "0"))
 .join("")
 .toUpperCase();
}

export function mixDark(primaryHex, pct = 30) {
 const p = hex(primaryHex);
 const r = parseInt(p.slice(0, 2), 16);
 const g = parseInt(p.slice(2, 4), 16);
 const b = parseInt(p.slice(4, 6), 16);
 const t = pct / 100;
 const mix = (c) => Math.round(c * (1 - t));
 return [mix(r), mix(g), mix(b)]
 .map((n) => n.toString(16).padStart(2, "0"))
 .join("")
 .toUpperCase();
}

/**
 * 色板：优先用主题显式 deep/accent/light（深→主→中→浅阶梯），
 * 缺省再从 primary 派生，避免 accent≈light。
 * @param {string} primary
 * @param {Record<string, string>} [theme]
 */
export function brandColors(primary, theme = {}) {
 const p = hex(theme.primary || primary) || FALLBACK_PALETTE.primary;
 const deep = hex(theme.deep) || mixDark(p, 42) || FALLBACK_PALETTE.deep;
 const accent = hex(theme.accent) || mixLight(p, 28) || FALLBACK_PALETTE.accent;
 const light =
 hex(theme.light) || hex(theme.secondary_accent) || mixLight(p, 55) || FALLBACK_PALETTE.light;
 return {
 ...FALLBACK_PALETTE,
 primary: p,
 deep,
 accent,
 light,
 cardBg: hex(theme.panel) || mixLight(p, 88) || FALLBACK_PALETTE.cardBg,
 cardBg2: hex(theme.panel_medium) || mixLight(p, 82) || FALLBACK_PALETTE.cardBg2,
 white: hex(theme.white) || FALLBACK_PALETTE.white,
 text: hex(theme.text) || FALLBACK_PALETTE.text,
 muted: hex(theme.text_muted || theme.text_secondary) || FALLBACK_PALETTE.muted,
 };
}

/** 浅卡 md / 实心卡 lg —— 默认卡阴影 */
export function cardShadow(primaryHex, solid = false) {
 return shadowOf(primaryHex, solid ? "lg" : "md");
}

export function recipeOf(name) {
 return METRICS[name] || METRICS.Soft;
}
