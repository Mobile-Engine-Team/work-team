#!/usr/bin/env node
// pipeline-commit.mjs — 单状态原子提交。
// worker 用 write 工具把契约 payload 写入 workspace 的临时提交文件，本脚本由编排器执行：
// 校验 → 原子合并进 01-run-state.json → 删除临时提交文件 → stdout 输出短回执。
// 合并只由编排器串行调用，无并发竞态；失败时保留提交文件供排查。
//
// 用法：
//   node pipeline-commit.mjs stage <workspace_dir> <node> <round>
//     读取 <workspace>/.commit-<node>-r<round>.json 并合并（intent/planning/local_research/web_research/outline）
//   node pipeline-commit.mjs part <workspace_dir> <batch-NN>
//     读取 <workspace>/.commit-writing-<batch-NN>.md 并存入 execution.writing_parts

import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { citationLabel, extractCitations, findDrift, normalizeOutputFormat, resolveSectionTitleOverrides, resolveStyle } from '../shared/citation-style.mjs';

const [mode, workspaceArg, ...rest] = process.argv.slice(2);
if (!mode || !workspaceArg) throw new Error('用法：node pipeline-commit.mjs <stage|part> <workspace_dir> [...]');
const workspace = resolve(workspaceArg);
const statePath = resolve(workspace, '01-run-state.json');

const ENGINE = 'mobilework_search';
const STAGE_NODES = new Set(['intent', 'planning', 'local_research', 'web_research', 'outline']);
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const load = async () => readJson(statePath).catch(() => { throw new Error('缺少 01-run-state.json；必须先执行 pipeline-state.mjs init'); });
const save = async (state) => {
  const temporary = `${statePath}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporary, statePath);
};
const ensureObject = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} 必须是 JSON object`);
  return value;
};
const hasActiveExecution = (state, node, roundNumber, segment = '') => {
  const events = state.execution?.events || [];
  const candidates = events.filter((event) => event.event === 'started' && event.node === node && Number(event.round ?? 0) === Number(roundNumber) && String(event.segment || '') === segment);
  if (!candidates.length) return false;
  const started = candidates.reduce((latest, event) => (Number(event.sequence ?? 0) > Number(latest.sequence ?? 0) ? event : latest));
  return !events.some((later) => Number(later.sequence ?? 0) > Number(started.sequence ?? 0) && later.node === node && Number(later.round ?? 0) === Number(roundNumber) && String(later.segment || '') === segment && ['completed', 'failed'].includes(later.event));
};
const rebuildRegistry = (state) => {
  const research = state.research ?? (state.research = { local: null, web_rounds: [], citation_registry: [] });
  const existing = new Map((research.citation_registry || []).filter((item) => item.key).map((item) => [item.key, item]));
  const rows = [];
  const local = research.local || {};
  for (const source of local.sources || []) {
    const sourceId = String(source.source_id || '').trim();
    if (!sourceId) continue;
    const key = `local:${sourceId}`;
    rows.push({ key, kind: 'local', evidence_eligible: true, title: source.title || sourceId, target: source.path || existing.get(key)?.target || sourceId, site: '用户提供的本地材料', published_at: '' });
  }
  const seen = new Set(rows.map((row) => row.key));
  for (const roundData of [...(research.web_rounds || [])].sort((a, b) => Number(a.round ?? 0) - Number(b.round ?? 0))) {
    for (const source of roundData.sources || []) {
      const key = String(source.url || '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push({ key, kind: 'web', evidence_eligible: true, title: source.title || key, target: key, site: source.site || '', published_at: source.published_at || '' });
    }
  }
  for (const roundData of [...(research.web_rounds || [])].sort((a, b) => Number(a.round ?? 0) - Number(b.round ?? 0))) {
    for (const candidate of roundData.bibliography_candidates || []) {
      const key = candidate.url;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ key, kind: 'web', evidence_eligible: false, title: candidate.title, target: key });
    }
  }
  for (const candidate of existing.values()) {
    if (candidate.evidence_eligible !== false || seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    rows.push({ key: candidate.key, kind: 'web', evidence_eligible: false, title: candidate.title, target: candidate.target });
  }
  const style = resolveStyle(state);
  research.citation_registry = rows.map((row, index) => ({ n: index + 1, label: citationLabel(style, index + 1), ...row }));
};
const receipt = (output) => process.stdout.write(`${JSON.stringify(output)}\n`);

if (mode === 'stage') {
  const [node, roundValue] = rest;
  const round = Number(roundValue);
  if (!node || !Number.isInteger(round) || round < 1 || round > 2) throw new Error('用法：node pipeline-commit.mjs stage <workspace_dir> <node> <round 1-2>');
  if (!STAGE_NODES.has(node)) throw new Error(`不支持的 stage node：${node}`);
  const payloadPath = resolve(workspace, `.commit-${node}-r${round}.json`);
  const payload = ensureObject(await readJson(payloadPath).catch(() => { throw new Error(`提交文件缺失或为空：${payloadPath}`); }), 'payload');
  const state = await load();
  if (!hasActiveExecution(state, node, round)) throw new Error(`没有匹配的活动 Task：${node} round=${round}`);

  let summary;
  if (node === 'intent') {
    state.intent = ensureObject(payload.intent, 'payload.intent');
    state.requirements = ensureObject(payload.requirements, 'payload.requirements');
    // 输出格式契约（引用标记样式、章节标题覆盖）在此单点规范化；下游脚本与 writer 只读不写。
    state.requirements.output_format = normalizeOutputFormat(state.requirements.output_format);
    summary = { requirements: (state.requirements.must_cover || []).length };
  } else if (node === 'planning') {
    state.plan = ensureObject(payload.plan ?? payload, 'payload.plan');
    summary = { web_queries: (state.plan.web_queries || []).length };
  } else if (node === 'local_research') {
    const local = ensureObject(payload.local ?? payload, 'payload.local');
    state.research ?? (state.research = {});
    state.research.local = local;
    rebuildRegistry(state);
    summary = { evidence_cards: (local.evidence_cards || []).length };
  } else if (node === 'web_research') {
    const roundData = ensureObject(payload.round_data ?? payload, 'payload.round_data');
    roundData.round = round;
    for (const source of roundData.sources || []) source.engine = ENGINE;
    if (roundData.bibliography_candidates !== undefined) {
      if (!Array.isArray(roundData.bibliography_candidates)) throw new Error('bibliography_candidates 必须是标题和 URL 数组');
      roundData.bibliography_candidates = roundData.bibliography_candidates.map((candidate) => {
        if (!candidate || typeof candidate !== 'object') throw new Error('参考资料目录条目无效');
        const title = String(candidate.title || '').trim();
        const urlValue = String(candidate.url || '').trim();
        if (title.length < 2 || title.length > 220 || urlValue.length > 1000) throw new Error('参考资料目录标题或 URL 无效');
        try {
          const url = new URL(urlValue);
          if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('unsafe');
        } catch { throw new Error('参考资料目录包含无效或不安全的 URL'); }
        return { title, url: urlValue };
      });
    }
    const research = state.research ?? (state.research = { local: null, web_rounds: [], citation_registry: [] });
    research.web_rounds = [...(research.web_rounds || []).filter((item) => Number(item.round ?? 0) !== round), roundData].sort((a, b) => Number(a.round ?? 0) - Number(b.round ?? 0));
    const followUps = roundData.follow_up_queries || [];
    if (round === 1) {
      state.plan ?? (state.plan = {});
      state.plan.round_2_web_queries = followUps;
    }
    rebuildRegistry(state);
    delete roundData.bibliography_candidates; // 已纳入注册表，避免同一批标题/URL 在状态中存两份。
    summary = { sources: (roundData.sources || []).length, follow_up_queries: followUps.length };
  } else {
    state.analysis = ensureObject(payload.analysis, 'payload.analysis');
    state.outline = ensureObject(payload.outline, 'payload.outline');
    // 大纲批准门禁：摘要与第 1 章的结构不变式在此校验（用户标题覆盖优先）。
    // 最终验收器不再硬编码标题，唯一事实源是批准大纲的 writing_plan.expected_headings。
    const sections = Array.isArray(state.outline.sections) ? state.outline.sections : [];
    if (!sections.length) throw new Error('outline.sections 为空，无法合并');
    const overrides = resolveSectionTitleOverrides(state);
    const abstractSection = sections[0];
    const expectedAbstractTitle = overrides.abstract || '摘要';
    if (String(abstractSection.section_number ?? '').trim() !== '' || (Array.isArray(abstractSection.subsections) && abstractSection.subsections.length)) throw new Error('大纲第一章节必须是摘要角色：无编号、无子章节（标题默认“摘要”，用户覆盖时以 output_format 为准）');
    if (String(abstractSection.section_title || '').trim() !== expectedAbstractTitle) throw new Error(`大纲摘要章节标题必须为「${expectedAbstractTitle}」`);
    const introSection = sections[1];
    if (!introSection || String(introSection.section_number ?? '').trim() !== '1') throw new Error('大纲第二节必须是编号为 1 的第 1 章');
    const expectedIntroTitle = overrides.introduction || '引言';
    if (String(introSection.section_title || '').trim() !== expectedIntroTitle) throw new Error(`大纲第 1 章标题必须为「${expectedIntroTitle}」且不带冒号或副标题`);
    summary = { sections: sections.length };
  }

  await save(state);
  await rm(payloadPath, { force: true });
  receipt({ status: 'committed', node, round, ...summary });
  process.exit(0);
}

if (mode === 'part') {
  const [segment] = rest;
  const payloadPath = resolve(workspace, `.commit-writing-${segment || ''}.md`);
  if (!segment || !/^batch-\d{2,}$/.test(segment)) throw new Error('segment 必须是 batch-NN');
  const body = (await readFile(payloadPath, 'utf8').catch(() => { throw new Error(`提交文件缺失或为空：${payloadPath}`); })).replace(/^\uFEFF/, '').trim();
  if (!body.startsWith('## ')) throw new Error('章节正文必须从 ## 标题开始');
  if (/^##\s+参考文献\s*$/m.test(body)) throw new Error('分批正文不得包含参考文献章节');

  const state = await load();
  if (!hasActiveExecution(state, 'writing', 1, segment)) throw new Error(`没有匹配的活动 writing Task：${segment}`);
  const plan = state.outline?.writing_plan || {};
  const batch = (plan.batches || []).find((item) => item.segment === segment);
  if (!batch) throw new Error(`writing_plan 中不存在 ${segment}`);
  for (const heading of batch.expected_headings || []) {
    if ((body.match(new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'gm')) || []).length !== 1) throw new Error(`章节正文缺少或重复计划标题：${heading}`);
  }
  const allowed = new Set((state.research?.citation_registry || []).filter((item) => item.evidence_eligible !== false).map((item) => Number(item.n)));
  const style = resolveStyle(state);
  const drifted = findDrift(body, style);
  if (drifted.length) throw new Error(`章节正文存在与要求台账引用样式（${style.kind}）不一致的标记：${drifted.join(' ')}`);
  const used = [...new Set(extractCitations(body, style).map((citation) => citation.n))];
  const unknown = used.filter((n) => !allowed.has(n)).sort((a, b) => a - b);
  if (unknown.length) throw new Error(`章节正文使用了未准入或未登记的引用：${unknown.join(', ')}`);
  const execution = state.execution ?? (state.execution = {});
  const parts = execution.writing_parts ?? (execution.writing_parts = {});
  if (parts[segment]) throw new Error(`writing part 已存在，不得覆盖：${segment}`);
  const digest = createHash('sha256').update(body, 'utf8').digest('hex');
  parts[segment] = { markdown: `${body}\n`, sha256: digest, chars: body.length, citations: used.sort((a, b) => a - b) };

  await save(state);
  await rm(payloadPath, { force: true });
  receipt({ status: 'committed', node: 'writing', segment, chars: body.length, sha256: digest });
  process.exit(0);
}

throw new Error(`未知命令：${mode}`);
