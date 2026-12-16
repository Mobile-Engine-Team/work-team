#!/usr/bin/env node
// 交付验收：结构、引用、发布状态与统计。渲染主体在 dm-viz（report-render 技能薄壳）与
// publish-report.mjs 中完成；本脚本校验 HTML/PDF 产物、31-render-state.json 哈希一致性和
// DAG 轨迹，PDF 导出失败时按降级交付记录原因，不算验收失败。

import { readFile, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPostprocessedReferences, assertRenderedHtml, sha256File } from './publication-guards.mjs';
import { extractCitations, findDrift, markerOf, resolveStyle } from '../shared/citation-style.mjs';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node validate-run.mjs <workspace_dir>');
const readText = async (name) => (await readFile(resolve(workspace, name), 'utf8')).replace(/^\uFEFF/, '');
const readJson = async (name) => JSON.parse(await readText(name));
const fileSize = async (name) => {
  const info = await stat(resolve(workspace, name)).catch(() => null);
  return info?.isFile() ? info.size : 0;
};
const required = ['00-input.json', '00-execution-trace.json', '01-safety.json', '01-requirements.json', '02-intent.json', '03-plan.json', '10-outline.json', '20-report.md', '22-references.json', '23-reference-state.json', '30-report.html', '31-render-state.json'];
const sizes = {};
for (const name of required) {
  const size = await fileSize(name);
  if (!size) throw new Error(`缺少或为空：${name}`);
  sizes[name] = size;
}

const pipeline = fileURLToPath(new URL('./pipeline-state.mjs', import.meta.url));
const result = spawnSync(process.execPath, [pipeline, 'validate', workspace], { encoding: 'utf8' });
if (result.status !== 0) throw new Error(`MW Medium DAG 验收失败：${(result.stderr || result.stdout).trim()}`);

const safety = await readJson('01-safety.json');
if (safety.is_safe !== true) throw new Error('轻量安全关键词检查未通过');
const input = await readJson('00-input.json');
if (Number(input.target_word_count || 0) > 30000) throw new Error('目标字数超过 MW Medium 的 30000 字上限');
const markdown = await readText('20-report.md');
if (/<\/?cite>/i.test(markdown)) throw new Error('Markdown 仍含未处理引用标签');
if (!/^## 参考文献\s*$/m.test(markdown)) throw new Error('Markdown 缺少唯一参考文献章节');
if (!/<\/html>\s*$/.test(await readText('30-report.html'))) throw new Error('HTML 结构不完整');
await assertPostprocessedReferences(workspace);
await assertRenderedHtml(resolve(workspace, '30-report.html'));

const refs = await readJson('22-references.json');
if (!Array.isArray(refs) || refs.some((item) => !item.n || !item.target)) throw new Error('参考文献记录无效');
if (refs.some((item) => /bocha/i.test(String(item.engine || '')))) throw new Error('产物中出现已禁用的博查搜索来源');

// 引用标记样式一致性：事实源 01-requirements.json.output_format（intent 提取、
// build-requirements 规范化）。正文出现与配置样式不一致的标记（numeric 却写 [SRC-01]、
// labeled 却写 [1]、错误前缀或填充位数）即验收失败，不允许静默降级为数字格式。
const requirementsArtifact = await readJson('01-requirements.json');
const citationStyle = resolveStyle({ requirements: requirementsArtifact });
const [reportBody] = markdown.split(/^## 参考文献\s*$/m);
const driftedMarkers = findDrift(reportBody, citationStyle);
if (driftedMarkers.length) throw new Error(`正文引用标记样式与 requirements.output_format（${citationStyle.kind}）不一致：${driftedMarkers.join(' ')}`);
const usedCitationNumbers = [...new Set(extractCitations(reportBody, citationStyle).map((citation) => citation.n))].sort((a, b) => a - b);
if (!usedCitationNumbers.length) throw new Error('正文没有任何符合约定样式的引用');
const referenceNumberSet = new Set(refs.map((item) => Number(item.n)));
const unknownCitations = usedCitationNumbers.filter((n) => !referenceNumberSet.has(n));
if (unknownCitations.length) throw new Error(`正文引用了参考文献未登记的编号：${unknownCitations.map((n) => markerOf(citationStyle, n)).join(' ')}`);
if (citationStyle.kind === 'labeled') {
  const referenceLines = [...markdown.split(/^## 参考文献\s*$/m)[1].matchAll(/^(\d+)\.\s+(.+)$/gm)];
  for (const [, number, rest] of referenceLines) {
    if (!rest.includes(`编号 ${markerOf(citationStyle, Number(number))}`)) throw new Error(`参考文献编号 ${number} 缺少「编号 ${markerOf(citationStyle, Number(number))}」标注映射`);
  }
}

// 期望标题：唯一事实源是 11-writing-plan.json（批准大纲的确定性投影），
// 验收不硬编码“摘要/引言”等标题结构。
const writingPlan = await readJson('11-writing-plan.json');
const expectedHeadings = (writingPlan.batches || []).flatMap((batch) => batch.expected_headings || []);
if (!expectedHeadings.length) throw new Error('11-writing-plan.json 缺少 expected_headings，无法验证报告结构');
const markdownLines = markdown.split(/\r?\n/).map((line) => line.trim());
let previousHeadingIndex = -1;
for (const heading of expectedHeadings) {
  const indexes = markdownLines.flatMap((line, index) => line === heading ? [index] : []);
  if (indexes.length !== 1) throw new Error(`最终 Markdown 缺少或重复计划标题：${heading}`);
  if (indexes[0] <= previousHeadingIndex) throw new Error(`最终 Markdown 章节顺序与 writing_plan 不一致：${heading}`);
  previousHeadingIndex = indexes[0];
}
const trace = await readJson('00-execution-trace.json');
const visualizationEvent = trace.events.findLast((event) => event.node === 'visualization' && ['completed', 'failed'].includes(event.event));
const researchRounds = trace.events.filter((event) => ['local_research', 'web_research'].includes(event.node) && event.event === 'completed').map((event) => event.round);
const finalResearchRound = Math.max(0, ...researchRounds);
const unresolvedGaps = [];
for (const metaName of finalResearchRound > 0 ? [`05-web-findings-${finalResearchRound}.meta.json`, `05-local-findings-${finalResearchRound}.meta.json`] : []) {
  const meta = await readJson(metaName).catch(() => null);
  for (const gap of meta?.blocking_p0_gaps || []) unresolvedGaps.push(gap);
}
const chineseChars = (markdown.split(/^## 参考文献\s*$/m)[0].match(/[\u4e00-\u9fff]/g) || []).length;

const renderState = await readJson('31-render-state.json');
if (renderState.generator !== 'publish-report.mjs' || renderState.visualization_task_status !== visualizationEvent?.event) {
  throw new Error('发布状态与可视化轨迹不一致：必须由 publish-report.mjs 在可视化终态后生成');
}
if (renderState.report_sha256 !== await sha256File(resolve(workspace, '20-report.md'))) throw new Error('发布后 20-report.md 被改写，请重跑 publish-report.mjs');
if (renderState.html_sha256 !== await sha256File(resolve(workspace, '30-report.html'))) throw new Error('发布后 30-report.html 被改写，请重跑 publish-report.mjs');
const pdfGenerated = Boolean(renderState.pdf?.generated);
if (pdfGenerated) {
  const pdfSize = await fileSize('30-report.pdf');
  if (!pdfSize) throw new Error('31-render-state.json 声称 PDF 已生成，但缺少 30-report.pdf');
  sizes['30-report.pdf'] = pdfSize;
}

let visual = null;
if (visualizationEvent?.event === 'completed') {
  const visualSize = await fileSize('20-report.visual.json');
  if (!visualSize) throw new Error('缺少或为空：20-report.visual.json');
  sizes['20-report.visual.json'] = visualSize;
  visual = await readJson('20-report.visual.json');
}

const stats = {
  schema_version: 1,
  profile: 'mobilework-light',
  validated_at: new Date().toISOString(),
  delivery_status: pdfGenerated ? 'delivered_markdown_html_pdf' : 'delivered_markdown_html',
  report_chinese_chars: chineseChars,
  target_word_count: Number(input.target_word_count || 0),
  reference_count: refs.length,
  local_reference_count: refs.filter((item) => item.kind === 'local').length,
  web_reference_count: refs.filter((item) => item.kind === 'web').length,
  research_rounds: Math.max(0, ...trace.events.filter((event) => ['local_research', 'web_research'].includes(event.node) && event.event === 'completed').map((event) => event.round)),
  task_starts: trace.events.filter((event) => event.event === 'started').length,
  unresolved_p0_gaps: unresolvedGaps,
  visualization_mode: renderState.mode || 'unknown',
  visualization_task_status: visualizationEvent?.event || 'missing',
  visualization_figure_count: visual
    ? (visual.sections || []).flatMap((section) => section.blocks || []).filter((block) => ['chart', 'timeline'].includes(block.type)).length
    : 0,
  artifact_sizes: sizes,
  structural_validation_passed: true,
  multi_agent_dag_validated: true,
  content_review_agent_used: false,
  pdf_generated_by_default: pdfGenerated,
  pdf_failure_reason: pdfGenerated ? '' : String(renderState.pdf?.reason || '').slice(0, 300)
};
await writeFile(resolve(workspace, '40-stats.json'), `${JSON.stringify(stats, null, 2)}\n`, 'utf8');
process.stdout.write(`MW Medium 交付验收通过：${chineseChars} 个汉字，${refs.length} 条参考文献，Markdown + HTML${pdfGenerated ? ' + PDF' : '（PDF 导出失败已降级）'} 已就绪\n`);
