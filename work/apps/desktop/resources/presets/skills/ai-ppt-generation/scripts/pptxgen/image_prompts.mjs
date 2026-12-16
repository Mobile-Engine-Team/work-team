/**
 * Fast HTML 配图提示词（references/shared/image-prompts.md）。
 * 准确数字/标题由 HTML 原生文本承担；图只做氛围/图标素材。
 */

/** @typedef {"data-infographic"|"icon-flat"|"texture-background"|"process-map"|"system-map"} ImagePromptKind */

/**
 * @param {ImagePromptKind} kind
 * @param {{ theme?: string, ratio?: string, colorHint?: string }} [opt]
 */
export function buildImagePrompt(kind, opt = {}) {
 const ratio = opt.ratio || (kind === "icon-flat" ? "1:1" : "16:9");
 const theme = opt.theme || "业务主题";
 const color = opt.colorHint || "当前主题色与中性色";
 switch (kind) {
 case "data-infographic":
 return (
 `生成一张${ratio}数据氛围信息图，主题是：${theme}。` +
 `使用抽象柱形、折线、模块化色块、放大数字轮廓或几何图形表达数据感，` +
 `但不要生成需要准确读取的数字或表格。整体清晰、克制、留白充足。配色倾向${color}。` +
 `不要文字、logo、水印、页眉页脚。`
 );
 case "icon-flat":
 return (
 `生成一个 1:1 简洁扁平图标，概念是：${theme}。` +
 `使用${color}，线条清晰，背景透明或纯色，适合缩小到 PPT/HTML 中作为小图标。` +
 `不要文字、logo、水印、复杂场景或照片质感。`
 );
 case "process-map":
 return (
 `生成一张${ratio}流程氛围图，主题是：${theme}。` +
 `用抽象节点、细线、阶段色块表达流程感，内部只允许极短占位标签。` +
 `不要长文字、真实 logo、页眉页脚。配色倾向${color}。`
 );
 case "system-map":
 return (
 `生成一张${ratio}系统关系视觉，展示：${theme}之间的连接关系。` +
 `使用清晰节点、细线、分层结构和适度留白。内部只允许极短占位标签。` +
 `不要长文字、真实 logo、页眉页脚。配色倾向${color}。`
 );
 case "texture-background":
 return (
 `生成一张${ratio}低对比背景纹理，视觉关键词是：${theme}。` +
 `整体安静、均匀、低细节。不要文字、图标、logo、水印、边框或强主体。`
 );
 default:
 return `生成一张${ratio}克制配图，主题是：${theme}。不要文字、logo、水印。`;
 }
}

/**
 * 为 fast HTML 页规划 AI 槽（有源图则跳过）。
 * @param {{ title?: string, lead?: string, images?: unknown[], page_motif?: string }} page
 * @param {{ primary?: string }} [opt]
 */
export function planHtmlImageSlots(page, opt = {}) {
 const imgs = Array.isArray(page.images) ? page.images.filter(Boolean) : [];
 if (imgs.length) return [];
 const motif = String(page.page_motif || "").toLowerCase();
 const blob = `${page.title || ""} ${page.lead || ""}`;
 const colorHint = opt.primary ? `#${String(opt.primary).replace(/^#/, "")}` : "主题色";
 /** @type {{ kind: ImagePromptKind, ratio: string, theme: string, prompt: string }[]} */
 const slots = [];
 if (/数据|指标|kpi|统计|增长/.test(blob) || motif === "kpi") {
 const theme = String(page.title || "指标趋势");
 slots.push({
 kind: "data-infographic",
 ratio: "16:9",
 theme,
 prompt: buildImagePrompt("data-infographic", { theme, ratio: "16:9", colorHint }),
 });
 } else if (/架构|系统|生态|分层|模块/.test(blob) || motif === "architecture") {
 const theme = String(page.title || "系统分层");
 slots.push({
 kind: "system-map",
 ratio: "16:9",
 theme,
 prompt: buildImagePrompt("system-map", { theme, ratio: "16:9", colorHint }),
 });
 } else if (/流程|闭环|循环|反馈/.test(blob) || motif === "loop" || motif === "process") {
 const theme = String(page.title || "流程闭环");
 slots.push({
 kind: "process-map",
 ratio: "16:9",
 theme,
 prompt: buildImagePrompt("process-map", { theme, ratio: "16:9", colorHint }),
 });
 } else {
 // 默认给能力页准备扁平图标概念（由布局用 Lucide；此槽供可选 AI 图标素材）
 const theme = String(page.title || "能力模块");
 slots.push({
 kind: "icon-flat",
 ratio: "1:1",
 theme,
 prompt: buildImagePrompt("icon-flat", { theme, colorHint }),
 });
 }
 return slots;
}
