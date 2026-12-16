#!/usr/bin/env node
// validate-run.mjs — 最终交付验收（K06 修复后的契约）。
// 1) 标题唯一事实源是批准大纲的 writing_plan.expected_headings，本脚本不再硬编码“摘要/1 引言”；
//    摘要与第 1 章的结构不变式由 pipeline-commit.mjs 在大纲合并门禁校验。
// 2) 引用标记样式由 state.requirements.output_format 决定（citation-style.mjs 共享契约）；
//    正文出现与配置样式不一致的标记（如用户要 [SRC-01] 却写了 [1]）即验收失败。
// 3) 验收结果无论成败都原子写入 execution.delivery_validation 回执（含 receipt_id、报告
//    哈希、统计与失败清单；失败时 execution.status=validation_failed）。回执写不进去同样
//    算验收失败——最终完成声明必须引用该回执。

import { createHash } from 'node:crypto';
import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCitations, findDrift, markerOf, resolveStyle } from '../shared/citation-style.mjs';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node validate-run.mjs <workspace_dir>');
const statePath = resolve(workspace, '01-run-state.json');
const readText = async (name) => (await readFile(resolve(workspace, name), 'utf8')).replace(/^\uFEFF/, '');
const readJson = async (name) => JSON.parse(await readText(name));
const requireFile = async (name) => {
  const info = await stat(resolve(workspace, name)).catch(() => null);
  if (!info?.isFile() || info.size === 0) throw new Error(`缺少或为空：${name}`);
  return info;
};

const failures = [];
let state = null;
let markdown = '';
let reportBytes = 0;
let reportSha256 = createHash('sha256').update('').digest('hex');
let measuredWords = 0;
let uniqueCitationCount = 0;
let styleKind = 'numeric';

try {
  await requireFile('01-run-state.json');
  state = await readJson('01-run-state.json');
  const reportInfo = await requireFile('50-final-report.md');
  reportBytes = reportInfo.size;

  const pipeline = resolve(fileURLToPath(new URL('.', import.meta.url)), 'pipeline-state.mjs');
  const dagResult = spawnSync(process.execPath, [pipeline, 'validate', workspace], { encoding: 'utf8' });
  if (dagResult.status !== 0) throw new Error(`deepinsight DAG 验收失败：${(dagResult.stderr || dagResult.stdout).trim()}`);

  if (state.schema_version !== 7) throw new Error(`运行状态 schema 应为 7，当前为 ${state.schema_version}`);
  if (state.execution?.writing_parts) throw new Error('最终组装后仍残留临时 writing_parts 正文');
  const rawReport = await readFile(resolve(workspace, '50-final-report.md'));
  reportSha256 = createHash('sha256').update(rawReport).digest('hex');
  markdown = rawReport.toString('utf8').replace(/^\uFEFF/, '');

  if (/<\/?cite>/i.test(markdown)) throw new Error('Markdown 仍含 <cite> 中间标签');
  const placeholderPatterns = [
    /__(?:CH\d+_\d+|ABSTRACT)__/i,
    /\{\{[^}\n]+\}\}/,
    /\[(?:待补充|待插入|占位符)[^\]\n]*\]/,
    /(?:此处|这里)(?:插入|放置)(?:图|表|图片|图表)/,
    /\bTODO\b/i,
  ];
  if (placeholderPatterns.some((pattern) => pattern.test(markdown))) throw new Error('最终 Markdown 仍含占位符或待补内容');
  const referenceHeadings = markdown.match(/^## 参考文献\s*$/gm) || [];
  if (referenceHeadings.length !== 1) throw new Error('Markdown 必须有且只有一个“## 参考文献”');

  const expectedHeadings = (state.outline?.writing_plan?.batches || []).flatMap((batch) => batch.expected_headings || []);
  if (!expectedHeadings.length) throw new Error('writing_plan 缺少预期标题，无法验证长报告是否完整组装');
  const markdownLines = markdown.split(/\r?\n/).map((line) => line.trim());
  let previousHeadingIndex = -1;
  for (const heading of expectedHeadings) {
    const indexes = markdownLines.flatMap((line, index) => line === heading ? [index] : []);
    if (indexes.length !== 1) throw new Error(`最终 Markdown 缺少或重复计划标题：${heading}`);
    if (indexes[0] <= previousHeadingIndex) throw new Error(`最终 Markdown 章节顺序与 writing_plan 不一致：${heading}`);
    previousHeadingIndex = indexes[0];
  }
  if ((markdown.match(/^```/gm) || []).length % 2 !== 0) throw new Error('最终 Markdown 存在未闭合代码块，疑似批次输出截断');

  const [body, referenceAppendix = ''] = markdown.split(/^## 参考文献\s*$/m);
  const registry = state.research?.citation_registry;
  if (!Array.isArray(registry) || !registry.length) throw new Error('state.research.citation_registry 缺失或为空');
  const registryByNumber = new Map(registry.map((item) => [Number(item.n), item]));
  registry.forEach((item, index) => {
    if (item.n !== index + 1 || !item.key || !item.title || !item.target) throw new Error('引用注册表编号或字段无效');
  });

  const style = resolveStyle(state);
  styleKind = style.kind;
  const drifted = findDrift(body, style);
  if (drifted.length) throw new Error(`正文引用标记样式与 requirements.output_format（${style.kind}）不一致：${drifted.join(' ')}`);
  const citedNumbers = extractCitations(body, style).map((citation) => citation.n);
  const uniqueCitations = [...new Set(citedNumbers)];
  if (!uniqueCitations.length) throw new Error('正文没有任何符合约定样式的引用');
  for (const number of uniqueCitations) if (!registryByNumber.has(number) || registryByNumber.get(number).evidence_eligible === false) throw new Error(`正文引用了未准入或未登记的引用：${markerOf(style, number)}`);

  const referenceLines = [...referenceAppendix.matchAll(/^(\d+)\.\s+(.+)$/gm)];
  const referenceNumbers = referenceLines.map((match) => Number(match[1]));
  if (referenceNumbers.length !== new Set(referenceNumbers).size) throw new Error('参考文献存在重复编号');
  for (const number of uniqueCitations) if (!referenceNumbers.includes(number)) throw new Error(`参考文献缺少正文已使用的 ${markerOf(style, number)}`);
  if (referenceNumbers.length !== registry.length || referenceNumbers.some((number, index) => number !== index + 1)) throw new Error('参考文献必须按注册表完整列出并连续编号');
  for (const [index, match] of referenceLines.entries()) {
    const item = registry[index];
    const title = String(item.title).replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    const expected = item.kind === 'local' ? `《${item.title}》` : `[${title}](${String(item.target).replace(/\)/g, '%29')})`;
    if (!match[2].startsWith(expected)) throw new Error(`参考文献编号 ${item.n} 的标题或链接与注册表不一致`);
    if (style.kind === 'labeled' && !match[2].includes(`编号 ${markerOf(style, item.n)}`)) throw new Error(`参考文献编号 ${item.n} 缺少「编号 ${markerOf(style, item.n)}」标注映射`);
  }

  const highQualitySourceTypes = new Set(['official', 'regulatory', 'exchange', 'academic', 'company_primary', 'recognized_research', 'authoritative_media']);
  for (const round of state.research?.web_rounds || []) {
    for (const source of round.sources || []) {
      if (source.engine !== 'mobilework_search' || source.quality?.tier !== 'high' || !highQualitySourceTypes.has(source.quality?.source_type) || source.quality?.relevance !== 'direct' || source.quality?.evidence_completeness !== 'sufficient') {
        throw new Error('单一 state 中存在未通过高质量门禁的网络来源');
      }
    }
  }

  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length;) {
    if (!/^\s*\|.*\|\s*$/.test(lines[index])) { index += 1; continue; }
    const block = [];
    while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) block.push(lines[index++]);
    if (block.length < 2 || !/^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(block[1])) throw new Error('Markdown 表格缺少规范表头或分隔行');
    const columns = block[0].split('|').length;
    if (block.some((line) => line.split('|').length !== columns)) throw new Error('Markdown 表格列数不一致');
  }

  const countableBody = body
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[[^\]]+\]\([^)]+\)/g, '')
    .replace(/\|/g, ' ');
  const chineseChars = (countableBody.match(/[\u3400-\u9fff]/g) || []).length;
  const latinWords = (countableBody.replace(/[\u3400-\u9fff]/g, ' ').match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) || []).length;
  measuredWords = chineseChars + latinWords;
  const explicit = Boolean(state.requirements?.has_explicit_word_count);
  const targetWordCount = Number(
    state.requirements?.explicit_word_count
    || state.outline?.target_word_count
    || state.plan?.target_word_count
    || state.input?.target_word_count
    || 0
  );
  const minimumRequired = explicit && targetWordCount > 0 ? Math.ceil(targetWordCount * 0.9) : 0;
  if (minimumRequired && measuredWords < minimumRequired) throw new Error(`报告长度未满足用户明确目标：实测 ${measuredWords}，目标 ${targetWordCount}，最低验收 ${minimumRequired}`);
  uniqueCitationCount = uniqueCitations.length;

  const leftoverCommits = (await readdir(workspace)).filter((name) => name.startsWith('.commit-'));
  if (leftoverCommits.length) throw new Error(`存在未合并的临时提交文件：${leftoverCommits.join(', ')}`);
} catch (error) {
  failures.push(error.message);
}

// 验收回执：无论成败都原子写入单一 state；写不进去同样算失败。
if (state) {
  try {
    state.execution ?? (state.execution = {});
    state.execution.delivery_validation = {
      passed: failures.length === 0,
      receipt_id: `val-${reportSha256.slice(0, 12)}`,
      checked_at: new Date().toISOString(),
      report_sha256: reportSha256,
      report_bytes: reportBytes,
      citation_style: styleKind,
      measured_words: measuredWords,
      citations_used: uniqueCitationCount,
      failures,
    };
    state.execution.status = failures.length ? 'validation_failed' : 'delivered';
    const temporary = `${statePath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(temporary, statePath);
  } catch (error) {
    failures.push(`验收回执写入失败：${error.message}`);
  }
}

if (failures.length) {
  process.stderr.write(`${failures.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`deepinsight Markdown 验收通过（回执 val-${reportSha256.slice(0, 12)}）：50-final-report.md ${reportBytes} bytes，${measuredWords} 字/词，${uniqueCitationCount} 个已注册引用\n`);
