#!/usr/bin/env node
// citation-style.mjs — 引用标记样式的唯一契约实现（K06 修复）。
// 事实源是 state.requirements.output_format；pipeline-state、pipeline-commit、validate-run
// 共同引用本模块。任何脚本都不得自写引用正则：多处硬编码必然漂移，导致用户要求的
// 来源标注格式（如 [SRC-01]）被静默替换为默认数字格式而验收仍然通过。
//
// 样式：
//   numeric（缺省）——正文标记 [3]，参考文献列表 N. …
//   labeled        ——正文标记 [SRC-03]（prefix + 零填充注册表 n），列表保持 N. 编号
//                     并附「编号 [SRC-03]」映射注释（兼容 report-render 的参考文献解析）。

const CANDIDATE_PATTERN = /\[(?:\d{1,4}|[A-Za-z][A-Za-z0-9_-]{0,15}-\d{1,4})\](?!\()/g;

export const resolveStyle = (state) => {
  const format = state?.requirements?.output_format;
  if (!format || format.citation_style !== 'labeled') return { kind: 'numeric', prefix: '', pad: 0 };
  const prefix = typeof format.citation_label_prefix === 'string' && format.citation_label_prefix.trim() ? format.citation_label_prefix.trim() : 'SRC-';
  const pad = Number.isInteger(format.citation_label_pad) && format.citation_label_pad >= 1 && format.citation_label_pad <= 4 ? format.citation_label_pad : 2;
  return { kind: 'labeled', prefix, pad };
};

export const markerOf = (style, n) => (style.kind === 'labeled' ? `[${style.prefix}${String(n).padStart(style.pad, '0')}]` : `[${n}]`);

export const citationLabel = (style, n) => (style.kind === 'labeled' ? `${style.prefix}${String(n).padStart(style.pad, '0')}` : String(n));

export const markerRegex = (style) => {
  if (style.kind === 'numeric') return /\[(\d+)\](?!\()/g;
  const escaped = style.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\[${escaped}(\\d{1,4})\\](?!\\()`, 'g');
};

// 引用分析前剥离围栏代码块：代码中的 [i-1]、[0] 等索引不是引用标记。
const stripCodeBlocks = (text) => String(text ?? '').replace(/```[\s\S]*?```/g, '');

// 提取正文中全部字面精确的合法引用标记（含 labeled 零填充校验；排除 markdown 链接文本）。
export const extractCitations = (text, style) => {
  const source = stripCodeBlocks(text);
  const found = [];
  for (const match of source.matchAll(markerRegex(style))) {
    const n = Number(match[1]);
    if (match[0] === markerOf(style, n)) found.push({ n, marker: match[0] });
  }
  return found;
};

// 漂移检测：出现与配置样式不一致的引用标记（裸数字、错误前缀、错误填充位数、numeric
// 模式下的字母前缀标记）即失败。K06 的直接防线：用户要 [SRC-xx] 而正文写 [N] 时，
// 验收必须拒绝，而不是按数字格式静默通过。
export const findDrift = (text, style) => {
  const source = stripCodeBlocks(text);
  const valid = new Set(extractCitations(source, style).map((citation) => citation.marker));
  const candidates = new Set([...source.matchAll(CANDIDATE_PATTERN)].map((match) => match[0]));
  return [...candidates].filter((marker) => !valid.has(marker));
};

export const resolveSectionTitleOverrides = (state) => {
  const overrides = state?.requirements?.output_format?.section_title_overrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return { abstract: '', introduction: '' };
  return {
    abstract: typeof overrides.abstract === 'string' ? overrides.abstract.trim() : '',
    introduction: typeof overrides.introduction === 'string' ? overrides.introduction.trim() : '',
  };
};

// intent 提交时规范化 output_format；不支持的用户格式在此抛错，强制走澄清而不是静默降级。
export const normalizeOutputFormat = (format) => {
  if (format === undefined || format === null) return { citation_style: 'numeric', section_title_overrides: { abstract: '', introduction: '' } };
  if (typeof format !== 'object' || Array.isArray(format)) throw new Error('requirements.output_format 必须是 JSON object');
  const style = String(format.citation_style ?? 'numeric');
  if (!['numeric', 'labeled'].includes(style)) throw new Error('output_format.citation_style 只支持 numeric 或 labeled；用户要求其它引用格式时必须在 intent 阶段向用户澄清，不得静默降级');
  const overrides = format.section_title_overrides ?? {};
  if (typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error('output_format.section_title_overrides 必须是 JSON object');
  const cleanTitle = (value, name) => {
    if (value === undefined || value === null) return '';
    const title = String(value).trim();
    if (!title) return '';
    if (title.length > 30 || /[#:：\n\r]/.test(title)) throw new Error(`section_title_overrides.${name} 必须是 30 字以内、不含编号符号、冒号或换行的标题`);
    return title;
  };
  const sectionTitleOverrides = { abstract: cleanTitle(overrides.abstract, 'abstract'), introduction: cleanTitle(overrides.introduction, 'introduction') };
  if (style === 'numeric') return { citation_style: 'numeric', section_title_overrides: sectionTitleOverrides };
  const prefix = String(format.citation_label_prefix ?? 'SRC-').trim();
  if (!prefix || prefix.length > 9 || !/^[A-Za-z][A-Za-z0-9_-]*-?$/.test(prefix)) throw new Error('citation_label_prefix 必须是 1–9 位、字母开头的字母数字前缀，可选结尾连字符');
  const pad = format.citation_label_pad === undefined || format.citation_label_pad === null ? 2 : Number(format.citation_label_pad);
  if (!Number.isInteger(pad) || pad < 1 || pad > 4) throw new Error('citation_label_pad 必须是 1–4 的整数');
  const sourceText = String(format.citation_source_text ?? '').trim();
  if (sourceText.length > 120) throw new Error('citation_source_text 不得超过 120 字');
  return { citation_style: 'labeled', citation_label_prefix: prefix, citation_label_pad: pad, citation_source_text: sourceText, section_title_overrides: sectionTitleOverrides };
};
