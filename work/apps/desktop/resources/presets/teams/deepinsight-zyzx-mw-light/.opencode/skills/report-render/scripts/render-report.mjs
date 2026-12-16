#!/usr/bin/env node
// report-render 共享渲染引擎：markdown 报告 → 带图表的 HTML。
// 用法：node render-report.mjs <input.md> [output.html]
// 输入只有 markdown；若同目录存在 <basename>.visual.json（viz 契约产物），则回填正文占位符、
// 校验组装图表（委托仓库级 chart-builder）；不存在则降级为纯文本模式（自动切章，无图表）。
// 章号自动识别（中文序号/数字/无编号 H2），宽ound松回填：块数不齐时并入最后一个占位符，正文永不丢失。
// 参考文献：自动剥离 md 末尾「## 参考文献」或「## 引用来源」章节并解析编号。
// 输出 HTML 与 PDF 均在 md 同目录：<basename>.html / <basename>.pdf。

import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const input = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node render-report.mjs <input.md> [output.html]');
if (!(await stat(input).then(() => true, () => false))) throw new Error(`markdown 不存在：${input}`);

const scriptDir = resolve(fileURLToPath(new URL('.', import.meta.url)));
const templatesDir = resolve(scriptDir, '..', 'templates');
const readText = async (path) => (await readFile(path, 'utf8')).replace(/^\uFEFF/, '');
const exists = async (path) => stat(path).then(() => true, () => false);

const mdName = basename(input).replace(/\.md$/i, '');
const visualPath = resolve(dirname(input), `${mdName}.visual.json`);
const outputPath = process.argv[3] ? resolve(process.argv[3]) : resolve(dirname(input), `${mdName}.html`);

const markdown = await readText(input);
const template = await readText(resolve(templatesDir, 'report.html.tpl'));
const printCss = await readText(resolve(templatesDir, 'report-print.css'));

// ---------- 参考文献章节剥离与解析（参考文献 / 引用来源 两种标题都认） ----------
const referenceHeading = markdown.match(/^[ \t]*##[ \t]*(?:参考文献|引用来源)[ \t]*$/m);
const reportBody = referenceHeading ? markdown.slice(0, referenceHeading.index) : markdown;
const references = [];
if (referenceHeading) {
  const refSection = markdown.slice(referenceHeading.index);
  // 兼容两种引用行格式：`N. [标题](url)`（引用来源风格）与 `[N] 《标题》（内部材料）`/`[N] [标题](url)`（参考文献风格）
  for (const line of refSection.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:\[(\d+)\]|(\d+)[.、．])[ \t]+(.+)$/);
    if (!match) continue;
    const n = Number(match[1] || match[2]);
    const rest = match[3].trim();
    const link = rest.match(/^\[(.*)\]\(([^)\s]+)\)(?:\s+—.*)?$/);
    const angle = rest.match(/^<([^>\s]+)>$/);
    const book = rest.match(/^《([^》]+)》/);
    if (link) references.push({ n, title: link[1].replace(/\\([\[\]])/g, '$1'), url: link[2] });
    else if (angle) references.push({ n, title: '', url: angle[1] });
    else if (book) references.push({ n, title: book[1], url: '' });
    else references.push({ n, title: rest.replace(/[（(]\s*内部材料\s*[)）]\s*$/, '').trim(), url: '' });
  }
}

// ---------- 章节切分（章号自动识别：中文序号「三、」/数字「3、」/无编号按文档顺序） ----------
const CHINESE_DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
// 章号归一化：去 ASCII 数字前导零（「## 02 政策」即第 2 章；__CH2_1__ 与 __CH02_1__ 等价）
const normalizeChapterNumber = (value) => {
  const parsed = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(parsed) && parsed > 0 ? String(parsed) : value;
};
const headingNumber = (heading) => {
  const ascii = heading.match(/^(\d+)[、.．\s]/)?.[1];
  if (ascii) return normalizeChapterNumber(ascii);
  const chinese = heading.match(/^([一二三四五六七八九十]{1,3})[、.．\s]/)?.[1];
  if (!chinese) return null;
  if (chinese === '十') return '10';
  if (chinese.length === 2 && chinese[0] === '十') return String(10 + (CHINESE_DIGITS[chinese[1]] || 0));
  if (chinese.length === 2 && chinese[1] === '十') return String((CHINESE_DIGITS[chinese[0]] || 0) * 10);
  if (chinese.length === 3 && chinese[1] === '十') return String((CHINESE_DIGITS[chinese[0]] || 0) * 10 + (CHINESE_DIGITS[chinese[2]] || 0));
  return CHINESE_DIGITS[chinese] != null ? String(CHINESE_DIGITS[chinese]) : null;
};
// 摘要章允许带编号前缀：「## 摘要」与「## 00 摘要」都对应 __ABSTRACT__
const stripLeadingChapterNumber = (heading) => heading
  .replace(/^\d+[、.．\s]*\s*/, '')
  .replace(/^[一二三四五六七八九十]{1,3}[、.．\s]*\s*/, '')
  .trim();
const h2Matches = [...reportBody.matchAll(/^##[ \t]+(.+)$/gm)];
const explicitNumbers = new Set(h2Matches.map((match) => headingNumber(match[1].trim())).filter(Boolean));
const isSeparator = (segment) => /^-{3,}$|^\*{3,}$|^_{3,}$/.test(segment.trim());
const chapters = [];
for (let index = 0; index < (h2Matches.length || 1); index += 1) {
  const heading = h2Matches[index] ? h2Matches[index][1].trim() : (reportBody.match(/^#\s+(.+)$/m)?.[1] || '正文').trim();
  const start = h2Matches[index] ? h2Matches[index].index + h2Matches[index][0].length : 0;
  const end = h2Matches[index + 1]?.index ?? reportBody.length;
  const chapterBody = reportBody.slice(start, end).trim();
  const explicit = headingNumber(heading);
  const number = explicit || (explicitNumbers.has(String(index + 1)) ? `x${index + 1}` : String(index + 1));
  const h3Matches = [...chapterBody.matchAll(/^###[ \t]+(.+)$/gm)];
  const pieces = [];
  if (!h3Matches.length) {
    for (const paragraph of chapterBody.split(/\n{2,}/).map((segment) => segment.trim()).filter(Boolean)) {
      if (!isSeparator(paragraph)) pieces.push(paragraph);
    }
  } else {
    const intro = chapterBody.slice(0, h3Matches[0].index).trim();
    for (let sub = 0; sub < h3Matches.length; sub += 1) {
      const piece = chapterBody.slice(h3Matches[sub].index, h3Matches[sub + 1]?.index ?? chapterBody.length).trim();
      if (piece) pieces.push(sub === 0 && intro ? `${intro}\n\n${piece}` : piece);
    }
  }
  const tableSegments = chapterBody.split(/\n{2,}/).map((segment) => segment.trim()).filter((segment) => segment && /^\|/m.test(segment));
  chapters.push({ number, heading, body: chapterBody, pieces, tablesStripped: tableSegments.length, hasH3: h3Matches.length > 0 });
}
const abstractChapter = chapters.find((chapter) => stripLeadingChapterNumber(chapter.heading) === '摘要');
const reportTitle = reportBody.match(/^#\s+(.+)$/m)?.[1]?.trim() || `${mdName} 报告`;

// ---------- visual JSON：回填模式 / 纯文本降级模式 ----------
let visual = null;
if (await exists(visualPath)) {
  visual = JSON.parse(await readText(visualPath));
}
const inTextMode = !visual || !Array.isArray(visual.sections) && !(visual.report && Array.isArray(visual.report.sections));

if (inTextMode) {
  // 纯文本模式：没有 viz 契约产物，自动把章节包成 sections（含表格，marked 可渲染），无图表
  visual = {
    title: reportTitle,
    subtitle: '',
    hero_stats: [],
    sections: chapters.map((chapter, index) => ({
      id: `ch${index + 1}`,
      level: 2,
      heading: chapter.heading,
      blocks: chapter.body ? [{ type: 'markdown', content: chapter.body }] : [],
    })),
  };
  process.stdout.write(`未找到 ${mdName}.visual.json，走纯文本模式（自动切章 ${chapters.length} 章，无图表）\n`);
} else {
  const sections = Array.isArray(visual.sections) ? visual.sections : visual.report.sections;
  if (!Array.isArray(visual.sections) && visual.report) visual = visual.report;
  if (!visual.title) visual.title = reportTitle;
  const placeholderPattern = /^__CH(\d+)_(\d+)__$/;
  // after 锚点归位（可选字段）：非 markdown block 带 after 时移到对应占位符块之后
  for (const section of sections) {
    const blocks = Array.isArray(section.blocks) ? section.blocks : [];
    const markdownKeys = new Set(blocks.filter((block) => block && block.type === 'markdown')
      .map((block) => String(block.content || '').trim())
      .filter((key) => /^__(?:ABSTRACT|CH\d+_\d+)__$/.test(key)));
    if (!markdownKeys.size) continue;
    const anchored = new Map();
    const base = [];
    for (const block of blocks) {
      const target = block && block.type !== 'markdown' ? String(block.after || '').trim() : '';
      if (target && markdownKeys.has(target)) {
        if (!anchored.has(target)) anchored.set(target, []);
        delete block.after;
        anchored.get(target).push(block);
      } else {
        base.push(block);
      }
    }
    section.blocks = base.flatMap((block) => {
      const key = block && block.type === 'markdown' ? String(block.content || '').trim() : '';
      return anchored.has(key) ? [block, ...anchored.get(key)] : [block];
    });
  }
  const allMarkdownBlocks = sections.flatMap((section) => (Array.isArray(section.blocks) ? section.blocks : [])).filter((block) => block && block.type === 'markdown');
  const placeholderBlocks = allMarkdownBlocks.filter((block) => placeholderPattern.test(String(block.content || '').trim()) || String(block.content || '').trim() === '__ABSTRACT__');
  const rawTextBlocks = allMarkdownBlocks.filter((block) => String(block.content || '').trim() && !placeholderPattern.test(String(block.content || '').trim()) && String(block.content || '').trim() !== '__ABSTRACT__');
  if (placeholderBlocks.length && rawTextBlocks.length) {
    throw new Error(`markdown block 混用了占位符与正文原文：按 viz 契约只应输出 __CH{N}_{M}__ / __ABSTRACT__ 占位符，正文由本脚本从 markdown 回填`);
  }

  if (placeholderBlocks.length) {
    const abstractBlocks = placeholderBlocks.filter((block) => String(block.content || '').trim() === '__ABSTRACT__');
    const slotsByChapter = new Map();
    for (const block of placeholderBlocks) {
      const text = String(block.content || '').trim();
      if (text === '__ABSTRACT__') continue;
      const match = text.match(placeholderPattern);
      const key = normalizeChapterNumber(match[1]);
      if (!slotsByChapter.has(key)) slotsByChapter.set(key, []);
      slotsByChapter.get(key).push({ block, m: Number(match[2]) });
    }
    const warnings = [];
    let replacements = 0;
    let mergedPieces = 0;
    for (const block of abstractBlocks) {
      if (abstractChapter) {
        block.content = abstractChapter.body;
        replacements += 1;
      } else {
        block.content = '';
        warnings.push('__ABSTRACT__ 未匹配到「摘要」章节，已置空');
      }
    }
    const coveredNumbers = new Set(abstractChapter && abstractBlocks.length ? [abstractChapter.number] : []);
    for (const chapter of chapters) {
      const slots = (slotsByChapter.get(chapter.number) || []).sort((a, b) => a.m - b.m);
      slotsByChapter.delete(chapter.number);
      if (!slots.length) continue;
      coveredNumbers.add(chapter.number);
      // 自适应粒度：代理占位符多于子节数（如全章连续编号、子节提升为 section 的写法）时，
      // 降到段落粒度顺序填充，保证每个占位符都有内容且顺序与正文一致
      let pieces = chapter.pieces;
      if (slots.length > pieces.length) {
        pieces = chapter.body.split(/\n{2,}/)
          .map((segment) => segment.trim())
          .filter((segment) => segment && !isSeparator(segment) && !/^\|/m.test(segment));
      }
      for (const slot of slots) slot.block.content = '';
      for (const [i, piece] of pieces.entries()) {
        const slot = slots[Math.min(i, slots.length - 1)];
        slot.block.content = slot.block.content ? `${slot.block.content}\n\n${piece}` : piece;
      }
      if (pieces.length > slots.length) mergedPieces += pieces.length - slots.length;
      replacements += slots.length;
    }
    for (const chapter of chapters) {
      if (!coveredNumbers.has(chapter.number) && chapter.pieces.length > 0) {
        warnings.push(`第 ${chapter.number} 章「${chapter.heading}」未被占位符覆盖，该章正文未进入 HTML`);
      }
    }
    for (const [key, slots] of slotsByChapter) {
      for (const slot of slots) slot.block.content = '';
      warnings.push(`占位符 __CH${key}_M__ 未匹配到任何章节（报告章号：${[...coveredNumbers].join('、')}），已置空`);
    }
    if (warnings.length) process.stdout.write(`警告：${warnings.join('；')}\n`);
    process.stdout.write(`正文回填：${replacements} 个占位符，并入 ${mergedPieces} 块，剥离 ${chapters.reduce((sum, chapter) => sum + chapter.tablesStripped, 0)} 个表格段\n`);
  }
}

// ---------- 图表闸门：委托仓库级 chart-builder（扁平 data 校验 + 确定性 option 组装） ----------
const chartBuilderCandidates = [
  resolve(scriptDir, '../../chart-builder/scripts/build-charts.mjs'),
  resolve(scriptDir, '../chart-builder/scripts/build-charts.mjs'),
];
const chartBuilderPath = (await Promise.all(chartBuilderCandidates.map((candidate) => access(candidate).then(() => candidate, () => null)))).find(Boolean);
if (!chartBuilderPath) throw new Error('缺少共享 chart-builder 脚本，请确认仓库级技能已部署');
const { injectChartOptions } = await import(pathToFileURL(chartBuilderPath).href);
const chartSummary = injectChartOptions(visual.sections || []);
process.stdout.write(`图表校验：${chartSummary.kept}/${chartSummary.total} 张通过`);
if (chartSummary.dropped.length) {
  process.stdout.write(`，已丢弃 ${chartSummary.dropped.length} 张：\n`);
  for (const dropped of chartSummary.dropped) process.stdout.write(`  - 「${dropped.title}」：${dropped.errors.join('；')}\n`);
} else {
  process.stdout.write('\n');
}

// ---------- 模板嵌入 ----------
const safeJson = (value) => JSON.stringify(value).replace(/<\/script>/gi, '<\\/script>');
const safeTitle = String(visual.title || reportTitle).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
let html = template
  .replaceAll('__TITLE__', safeTitle)
  .replace('__VISUAL_REPORT_JSON__', () => safeJson(visual))
  .replace('__REFERENCES_JSON__', () => safeJson(references))
  .replace('__PRINT_CSS__', () => printCss);
if (/__(?:TITLE|VISUAL_REPORT_JSON|REFERENCES_JSON|PRINT_CSS)__/.test(html)) throw new Error('模板仍有未替换占位符');

// ---------- 库本地化（三层兜底） ----------
// ① 包内 .opencode/lib/ 随包分发的 echarts/marked 直接内联进 HTML（离线可用、预览秒开、
//    成品不依赖外网；文件存在且大小达标才采用）；② 包内缺失时保留模板中的 npmmirror
//    锁定版本 CDN <script> 标签（打开 HTML 需外网）；③ 浏览器端保底——marked 缺失走
//    纯文本渲染、echarts 缺失图表降级为完整数据表，报告永不白屏。
const libDir = resolve(scriptDir, '..', '..', '..', 'lib');
const LIB_SPECS = [
  { tag: '<script src="https://registry.npmmirror.com/marked/12.0.2/files/marked.min.js"></script>', file: 'marked.min.js', minBytes: 10240 },
  { tag: '<script src="https://registry.npmmirror.com/echarts/5.5.1/files/dist/echarts.min.js"></script>', file: 'echarts.min.js', minBytes: 100000 },
];
const inlinedLibraries = [];
for (const spec of LIB_SPECS) {
  if (!html.includes(spec.tag)) continue;
  const libPath = resolve(libDir, spec.file);
  const info = await stat(libPath).then((item) => item.isFile() && item.size >= spec.minBytes ? item : null, () => null);
  if (!info) continue;
  const content = (await readFile(libPath, 'utf8')).replace(/^\uFEFF/, '').replace(/<\/script>/gi, '<\\/script>');
  html = html.replace(spec.tag, `<script>${content}</script>`);
  inlinedLibraries.push(spec.file);
}
if (inlinedLibraries.length) {
  process.stdout.write(`库内联：${inlinedLibraries.join('、')}（离线可用）\n`);
} else {
  process.stdout.write('包内 lib 缺失，HTML 依赖 npmmirror CDN 标签兜底（需外网）\n');
}

await writeFile(outputPath, html, 'utf8');
process.stdout.write(`HTML 报告完成：${outputPath}\n`);
process.stdout.write(`参考文献：${references.length} 条\n`);
