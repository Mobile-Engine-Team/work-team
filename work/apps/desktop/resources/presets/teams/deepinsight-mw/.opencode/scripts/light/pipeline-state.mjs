#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCitations, findDrift, markerOf, resolveStyle } from '../shared/citation-style.mjs';

const [command, workspaceArg, ...args] = process.argv.slice(2);
if (!command || !workspaceArg) throw new Error('用法：node pipeline-state.mjs <init|autoroute|route|start|complete|fail|skip|assemble|validate> <workspace_dir> [...]');
const workspace = resolve(workspaceArg);
const statePath = resolve(workspace, '01-run-state.json');
const contract = JSON.parse(await readFile(resolve(fileURLToPath(new URL('../..', import.meta.url)), 'pipeline/light/deepinsight-dag.json'), 'utf8'));
const policies = contract.execution_policy;
const nodes = new Map(contract.nodes.map((node) => [node.node, node]));
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const load = async () => readJson(statePath).catch(() => { throw new Error('缺少 01-run-state.json；必须先执行 init'); });
const save = async (state) => {
  const temporary = `${statePath}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporary, statePath);
};
const now = () => new Date().toISOString();
const events = (state) => state.execution?.events || [];
const nextSequence = (state) => (events(state).at(-1)?.sequence || 0) + 1;
const positive = (value, name) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${name} 必须是正整数`);
  return parsed;
};
const bool = (value, name) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} 必须是 true 或 false`);
};
const sameExecution = (a, b) => a.node === b.node && a.round === b.round && a.attempt === b.attempt && (a.segment || '') === (b.segment || '');
const activeExecutions = (state) => events(state).filter((event) => event.event === 'started' && !events(state).some((later) => later.sequence > event.sequence && sameExecution(later, event) && ['completed', 'failed'].includes(later.event)));
const completed = (state, node, round) => events(state).some((event) => event.event === 'completed' && event.node === node && (round === undefined || event.round === round));
const artifactInfo = async (relativePath) => {
  const path = resolve(workspace, relativePath);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size === 0) throw new Error(`产物缺失或为空：${relativePath}`);
  return { path: relativePath, size_bytes: info.size, sha256: createHash('sha256').update(await readFile(path)).digest('hex') };
};
const highQualitySourceTypes = new Set(['official', 'regulatory', 'exchange', 'academic', 'company_primary', 'recognized_research', 'authoritative_media']);
const singlePassTargetWords = 6000;
const maxBatchTargetWords = 6000;
const parallelWaveSize = 4;
const labelOf = (section) => String(section.section_number || '').trim() || '摘要';
const numberOf = (item) => String(item.section_number ?? item.subsection_number ?? '').trim();
const titleOf = (item) => String(item.section_title ?? item.subsection_title ?? '').trim();
const headingOf = (item, level = '##') => `${level} ${numberOf(item) ? `${numberOf(item)} ` : ''}${titleOf(item)}`;
const targetWordsOf = (item, fallback = 0) => Number.isFinite(Number(item?.target_words)) && Number(item.target_words) > 0 ? Number(item.target_words) : fallback;
const buildWritingPlan = (outline) => {
  const sections = outline?.sections;
  if (!Array.isArray(sections) || !sections.length) throw new Error('outline.sections 为空，无法规划写作批次');
  if (sections.some((section) => !String(section.section_title || '').trim())) throw new Error('大纲存在无标题章节，无法规划写作批次');
  const targetWordCount = targetWordsOf(outline, sections.reduce((sum, section) => sum + targetWordsOf(section), 0));
  const allExpectedHeadings = sections.flatMap((section) => [
    headingOf(section),
    ...(section.subsections || []).map((subsection) => headingOf(subsection, '###')),
  ]);
  if (targetWordCount <= singlePassTargetWords) {
    return {
      schema_version: 1,
      mode: 'single_pass',
      target_word_count: targetWordCount,
      single_pass_target_words: singlePassTargetWords,
      max_batch_target_words: maxBatchTargetWords,
      execution_mode: 'single_pass',
      parallel_wave_size: 1,
      batch_count: 1,
      batches: [{
        batch_index: 1,
        segment: 'batch-01',
        section_filter: sections.map(labelOf),
        parent_section: null,
        include_parent_heading: true,
        batch_target_words: targetWordCount,
        expected_headings: allExpectedHeadings,
      }],
    };
  }

  const units = [];
  for (const section of sections) {
    const sectionTarget = targetWordsOf(section);
    const subsections = Array.isArray(section.subsections) ? section.subsections : [];
    if (sectionTarget <= maxBatchTargetWords || !subsections.length) {
      units.push({
        section_filter: [labelOf(section)],
        parent_section: null,
        include_parent_heading: true,
        batch_target_words: sectionTarget,
        expected_headings: [headingOf(section), ...subsections.map((subsection) => headingOf(subsection, '###'))],
        oversized_without_subsections: sectionTarget > maxBatchTargetWords && !subsections.length,
      });
      continue;
    }

    let group = [];
    let groupWords = 0;
    const flush = () => {
      if (!group.length) return;
      const alreadyHasParent = units.some((unit) => unit.parent_section?.section_number === String(section.section_number || '').trim());
      units.push({
        section_filter: group.map((subsection) => String(subsection.subsection_number || '').trim()),
        parent_section: { section_number: String(section.section_number || '').trim(), section_title: String(section.section_title || '').trim() },
        include_parent_heading: !alreadyHasParent,
        batch_target_words: groupWords,
        expected_headings: [
          ...(!alreadyHasParent ? [headingOf(section)] : []),
          ...group.map((subsection) => headingOf(subsection, '###')),
        ],
      });
      group = [];
      groupWords = 0;
    };
    for (const subsection of subsections) {
      const subsectionWords = targetWordsOf(subsection, Math.ceil(sectionTarget / subsections.length));
      if (group.length && groupWords + subsectionWords > maxBatchTargetWords) flush();
      group.push(subsection);
      groupWords += subsectionWords;
    }
    flush();
  }

  const batches = [];
  for (const unit of units) {
    const previous = batches.at(-1);
    const canMerge = previous
      && previous.parent_section === null
      && unit.parent_section === null
      && !previous.oversized_without_subsections
      && !unit.oversized_without_subsections
      && previous.batch_target_words + unit.batch_target_words <= maxBatchTargetWords;
    if (!canMerge) {
      batches.push({ ...unit });
      continue;
    }
    previous.section_filter.push(...unit.section_filter);
    previous.batch_target_words += unit.batch_target_words;
    previous.expected_headings.push(...unit.expected_headings);
  }

  return {
    schema_version: 1,
    mode: 'outline_driven_section_batches',
    target_word_count: targetWordCount,
    single_pass_target_words: singlePassTargetWords,
    max_batch_target_words: maxBatchTargetWords,
    execution_mode: 'parallel_waves',
    parallel_wave_size: parallelWaveSize,
    batch_count: batches.length,
    batches: batches.map((batch, index) => ({ ...batch, batch_index: index + 1, segment: `batch-${String(index + 1).padStart(2, '0')}` })),
  };
};
const assertCitationRegistry = (state) => {
  const registry = state.research?.citation_registry;
  if (!Array.isArray(registry) || !registry.length) throw new Error('统一分析前必须在 state.research.citation_registry 建立引用注册表');
  registry.forEach((item, index) => {
    if (item.n !== index + 1 || !item.key || !item.title || !item.target) throw new Error('引用注册表必须从 1 连续编号，并包含 key/title/target');
  });
  const admittedWebUrls = (state.research?.web_rounds || []).flatMap((round) => round.sources || []).map((source) => source.url);
  if (admittedWebUrls.some((url) => !registry.some((item) => item.key === url && item.evidence_eligible !== false))) throw new Error('高质量网络来源必须全部以可引用来源进入注册表');
};
const assertStageState = (state, node, round) => {
  if (node === 'intent' && (!state.intent || !Array.isArray(state.requirements?.must_cover) || !state.requirements.must_cover.length)) throw new Error('intent 完成前必须把 intent 与完整 requirements 合并进单一 state');
  if (node === 'planning' && (!state.plan || !Array.isArray(state.plan.evidence_dimensions))) throw new Error('planning 完成前必须把 plan 合并进单一 state');
  if (node === 'local_research' && !state.research?.local) throw new Error('local_research 完成前必须把本地发现合并进 state.research.local');
  if (node === 'web_research') {
    const item = (state.research?.web_rounds || []).find((entry) => Number(entry.round) === Number(round));
    if (!item || !Array.isArray(item.evidence_points) || !Array.isArray(item.sources)) throw new Error(`web_research 第 ${round} 轮必须把提炼证据与来源合并进 state.research.web_rounds`);
    if (item.sources.some((source) => source.engine !== 'mobilework_search')) throw new Error('网络来源只允许 mobilework_search');
    for (const forbidden of ['raw_results', 'queries', 'query_runs', 'rejected_sources', 'all_sources']) {
      if (Object.hasOwn(item, forbidden)) throw new Error(`web_research 不得把 ${forbidden} 落入单一 state`);
    }
    const summary = item.quality_summary;
    if (!summary || !Number.isInteger(summary.raw_candidate_count) || !Number.isInteger(summary.admitted_source_count) || !Number.isInteger(summary.rejected_source_count)) throw new Error('web_research 必须仅保留质量统计摘要，不保留被拒来源明细');
    if (summary.admitted_source_count !== item.sources.length || summary.raw_candidate_count !== summary.admitted_source_count + summary.rejected_source_count) throw new Error('网络来源质量统计不一致');
    for (const source of item.sources) {
      if (!/^https?:\/\//i.test(source.url || '') || String(source.title || '').length < 4 || String(source.excerpt || '').length < 20) throw new Error('高质量来源缺少 URL、真实标题或证据摘要');
      if (source.quality?.tier !== 'high' || !highQualitySourceTypes.has(source.quality?.source_type) || source.quality?.relevance !== 'direct' || source.quality?.evidence_completeness !== 'sufficient' || String(source.quality?.reason || '').length < 8) throw new Error('只允许权威性、相关性和证据完整性都达标的 high 来源进入 state');
    }
    const admitted = new Set(item.sources.map((source) => source.url));
    if (item.bibliography_candidates !== undefined) {
      if (!Array.isArray(item.bibliography_candidates)) throw new Error('参考资料目录必须是数组');
      for (const candidate of item.bibliography_candidates) {
        if (!candidate || Object.keys(candidate).some((key) => !['title', 'url'].includes(key)) || String(candidate.title || '').trim().length < 2 || String(candidate.title).length > 220 || String(candidate.url || '').length > 1000) throw new Error('参考资料目录只允许简短标题和 URL');
        try {
          const url = new URL(candidate.url);
          if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('unsafe');
        } catch { throw new Error('参考资料目录包含无效或不安全的 URL'); }
      }
    }
    if (item.evidence_points.some((point) => !Array.isArray(point.source_refs) || !point.source_refs.length || point.source_refs.some((ref) => !admitted.has(ref)) || !['full_claim_support', 'contextual_only'].includes(point.evidence_scope))) throw new Error('每个网络证据点必须引用当轮高质量来源并声明有效证据范围');
    const followUps = item.follow_up_queries || [];
    if (!Array.isArray(followUps) || followUps.length > 3) throw new Error('第一轮补充查询必须为 0-3 条');
    if (Number(round) === 2 && followUps.length) throw new Error('第二轮后必须收敛，不得继续生成补充查询');
    for (const query of followUps) {
      if (!query.query || !query.gap || !query.new_evidence_path || !Array.isArray(query.requirement_ids) || !query.requirement_ids.length) throw new Error('补充查询必须对应实质要求缺口和新的证据路径');
    }
  }
  if (node === 'outline' && (!state.outline || !Array.isArray(state.outline.sections))) throw new Error('outline 完成前必须把统一分析与大纲合并进单一 state');
};

if (command === 'init') {
  const existing = await readJson(statePath).catch(() => ({}));
  const state = {
    schema_version: 7,
    pipeline: contract.pipeline,
    input: existing.input || null,
    intent: existing.intent || null,
    requirements: existing.requirements || null,
    plan: existing.plan || null,
    research: existing.research || { local: null, web_rounds: [], citation_registry: [] },
    analysis: existing.analysis || null,
    outline: existing.outline || null,
    execution: { created_at: existing.execution?.created_at || now(), status: 'initialized', route: null, events: [] },
  };
  await save(state);
  process.stdout.write('deepinsight 单状态运行已初始化\n');
  process.exit(0);
}

const state = await load();
if (!state.execution) throw new Error('01-run-state.json 缺少 execution');
if (command === 'autoroute') {
  if (!completed(state, 'planning')) throw new Error('必须先完成 planning 才能自动固化研究路由');
  const mode = state.intent?.research_mode;
  if (!['internal', 'hybrid', 'external'].includes(mode)) throw new Error('intent.research_mode 必须是 internal、hybrid 或 external');
  const attachments = state.input?.attachments || state.input?.files || [];
  const hasLocal = Array.isArray(attachments) && attachments.length > 0;
  const localRequired = mode === 'internal' || (mode === 'hybrid' && hasLocal);
  const webRequired = mode === 'external' || (mode === 'hybrid' && Array.isArray(state.plan?.web_queries) && state.plan.web_queries.length > 0);
  state.execution.route = { research_mode: mode, has_local_files: hasLocal, local_required: localRequired, web_required: webRequired, set_at: now() };
  state.execution.status = 'plan_ready_for_research';
  await save(state);
  process.stdout.write(`研究路由已自动固化：local=${localRequired} web=${webRequired}\n`);
  process.exit(0);
}
if (command === 'route') {
  const [mode, hasLocal, localRequired, webRequired] = args;
  if (!completed(state, 'planning')) throw new Error('必须先完成 planning 才能固化研究路由');
  if (!['internal', 'hybrid', 'external'].includes(mode)) throw new Error('研究模式必须是 internal、hybrid 或 external');
  state.execution.route = { research_mode: mode, has_local_files: bool(hasLocal, 'has_local_files'), local_required: bool(localRequired, 'local_required'), web_required: bool(webRequired, 'web_required'), set_at: now() };
  state.execution.status = 'plan_ready_for_research';
  await save(state);
  process.stdout.write('研究路由已固化，可直接开始研究\n');
  process.exit(0);
}
if (command === 'skip') {
  const [node, ...reasonParts] = args;
  if (!['local_research', 'web_research'].includes(node)) throw new Error('只允许跳过不适用的条件研究节点');
  state.execution.events.push({ sequence: nextSequence(state), event: 'skipped', node, reason: reasonParts.join(' ') || 'not applicable', at: now() });
  await save(state);
  process.stdout.write(`已记录跳过 ${node}\n`);
  process.exit(0);
}
if (command === 'start') {
  const [nodeName, agent, attemptValue, roundValue, segmentArg = ''] = args;
  const segment = segmentArg.startsWith('segment=') ? segmentArg.slice(8) : '';
  const node = nodes.get(nodeName);
  if (!node || node.agent !== agent) throw new Error(`${nodeName} 必须通过 Task 调用 ${node?.agent || '已登记 Agent'}`);
  const attempt = positive(attemptValue, 'attempt');
  const round = positive(roundValue, 'round');
  if (attempt > policies.max_attempts_per_round || round > node.max_rounds) throw new Error('超过该节点允许的模型尝试或业务轮次预算');
  const running = activeExecutions(state);
  const parallelWriting = nodeName === 'writing' && running.every((event) => event.node === 'writing');
  if (running.length && !parallelWriting) throw new Error(`仍有未结束 Task：${running.map((event) => event.node).join(', ')}`);
  if (parallelWriting && running.length >= parallelWaveSize) throw new Error(`并行写作每波最多 ${parallelWaveSize} 个 Task`);
  if (Number.isInteger(policies.max_total_task_starts) && events(state).filter((event) => event.event === 'started').length >= policies.max_total_task_starts) throw new Error('超过 Task 启动总预算');
  if (nodeName === 'intent' && !state.input?.topic) throw new Error('intent 前必须把用户完整需求写入 01-run-state.json.input');
  if (nodeName === 'planning' && !completed(state, 'intent')) throw new Error('尚未完成：intent');
  if (['local_research', 'web_research'].includes(nodeName) && (!completed(state, 'planning') || !state.execution.route)) throw new Error('研究前必须完成计划并固化路由');
  if (nodeName === 'web_research' && round === 2) {
    const followUps = state.plan?.round_2_web_queries || state.plan?.web_query_batches?.[1] || [];
    if (!followUps.length) throw new Error('第二轮必须由首轮实质证据缺口产生明确补充查询');
    if (followUps.length > 3 || followUps.some((query) => !query.gap || !query.new_evidence_path || !Array.isArray(query.requirement_ids) || !query.requirement_ids.length)) throw new Error('第二轮查询必须为 1-3 条，并说明 P0 缺口与新证据路径');
  }
  if (nodeName === 'outline' && !completed(state, 'local_research') && !completed(state, 'web_research')) throw new Error('统一分析前至少要完成一个研究节点');
  if (nodeName === 'outline') assertCitationRegistry(state);
  if (nodeName === 'writing' && !completed(state, 'outline')) throw new Error('尚未完成：outline');
  if (nodeName === 'visualization' && !events(state).some((event) => event.event === 'assembled' && event.node === 'writing')) throw new Error('visualization 前必须先完成写作并确定性组装 50-final-report.md');
  if (nodeName === 'writing') {
    const writingPlan = state.outline?.writing_plan;
    if (!writingPlan || !Array.isArray(writingPlan.batches) || writingPlan.batch_count !== writingPlan.batches.length) throw new Error('写作前缺少由大纲确定性生成的 writing_plan');
    const planned = writingPlan.batches.find((batch) => batch.segment === segment);
    if (!planned) throw new Error(`writing segment 未登记在 writing_plan：${segment || '(empty)'}`);
    const usedSegments = new Set(events(state).filter((event) => event.node === 'writing' && ['started', 'completed'].includes(event.event)).map((event) => event.segment));
    if (usedSegments.has(segment)) throw new Error('写作批次已经启动或完成，不得重复');
  }
  state.execution.events.push({ sequence: nextSequence(state), event: 'started', node: nodeName, agent, task_tool: 'Task', attempt, round, segment: segment || undefined, at: now() });
  state.execution.status = 'running';
  await save(state);
  process.stdout.write(`已登记 Task 开始：${nodeName}\n`);
  process.exit(0);
}
if (command === 'fail') {
  const [node, agent, attemptValue, roundValue, ...tail] = args;
  const segmentArg = tail[0]?.startsWith('segment=') ? tail.shift() : '';
  const reasonParts = tail;
  const target = { node, agent, attempt: Number(attemptValue), round: Number(roundValue), segment: segmentArg ? segmentArg.slice(8) : undefined };
  const current = activeExecutions(state).findLast((event) => sameExecution(event, target));
  if (!current) throw new Error('没有匹配的活动 Task');
  state.execution.events.push({ sequence: nextSequence(state), event: 'failed', ...target, task_tool: 'Task', reason: reasonParts.join(' '), at: now() });
  state.execution.status = 'failed_recoverable';
  await save(state);
  process.stdout.write(`已记录 Task 失败：${node}\n`);
  process.exit(0);
}
if (command === 'complete') {
  const [nodeName, agent, attemptValue, roundValue, ...tail] = args;
  const segmentArg = tail[0]?.startsWith('segment=') ? tail.shift() : '';
  const paths = tail;
  const target = { node: nodeName, attempt: Number(attemptValue), round: Number(roundValue), segment: segmentArg ? segmentArg.slice(8) : undefined };
  const current = activeExecutions(state).findLast((event) => sameExecution(event, target));
  if (!current) throw new Error('没有匹配的活动 Task');
  const node = nodes.get(nodeName);
  for (const path of paths) if (!(node.artifact_patterns || []).some((pattern) => new RegExp(pattern).test(path))) throw new Error(`${nodeName} 登记了不属于该节点的产物：${path}`);
  assertStageState(state, nodeName, Number(roundValue));
  if (nodeName === 'outline') state.outline.writing_plan = buildWritingPlan(state.outline);
  if (nodeName === 'writing') {
    const writingPlan = state.outline?.writing_plan;
    const planned = writingPlan?.batches?.find((batch) => batch.segment === target.segment);
    if (!planned) throw new Error(`writing segment 未登记在 writing_plan：${target.segment || '(empty)'}`);
    if (paths.length) throw new Error('并行写作批次只提交到单一 state；最终报告由 assemble 一次生成');
    const part = state.execution?.writing_parts?.[target.segment];
    if (!part?.markdown || !part?.sha256) throw new Error(`写作批次尚未通过 pipeline-commit.mjs part 提交：${target.segment}`);
  }
  const artifacts = await Promise.all(paths.map(artifactInfo));
  state.execution.events.push({ sequence: nextSequence(state), event: 'completed', node: nodeName, agent, task_tool: 'Task', attempt: Number(attemptValue), round: Number(roundValue), segment: current.segment, artifacts, at: now() });
  state.execution.status = 'running';
  await save(state);
  process.stdout.write(`已登记 Task 完成：${nodeName}\n`);
  process.exit(0);
}
if (command === 'assemble') {
  const writingPlan = state.outline?.writing_plan;
  const batches = writingPlan?.batches || [];
  if (!batches.length) throw new Error('缺少 writing_plan，无法组装报告');
  const completedSegments = new Set(events(state).filter((event) => event.event === 'completed' && event.node === 'writing').map((event) => event.segment));
  const parts = state.execution?.writing_parts || {};
  for (const batch of batches) {
    if (!completedSegments.has(batch.segment)) throw new Error(`写作批次尚未完成：${batch.segment}`);
    if (!parts[batch.segment]?.markdown) throw new Error(`写作批次正文缺失：${batch.segment}`);
  }
  const body = batches.map((batch) => String(parts[batch.segment].markdown).trim()).join('\n\n');
  for (const heading of batches.flatMap((batch) => batch.expected_headings || [])) {
    if ((body.match(new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'gm')) || []).length !== 1) throw new Error(`最终组装前标题缺失或重复：${heading}`);
  }
  const style = resolveStyle(state);
  const drifted = findDrift(body, style);
  if (drifted.length) throw new Error(`正文存在与 requirements.output_format 引用样式（${style.kind}）不一致的标记，拒绝组装：${drifted.join(' ')}`);
  const used = [...new Set(extractCitations(body, style).map((citation) => citation.n))].sort((a, b) => a - b);
  const registry = new Map((state.research?.citation_registry || []).map((item) => [Number(item.n), item]));
  if (used.some((n) => !registry.has(n) || registry.get(n).evidence_eligible === false)) throw new Error('正文存在未准入或未登记引用，拒绝组装');
  const references = [...registry.values()].map((item) => {
    const n = item.n;
    if (item.kind === 'local') {
      const localParts = ['用户提供的本地材料', ...(style.kind === 'labeled' ? [`编号 ${markerOf(style, n)}`] : [])];
      return `${n}. 《${item.title}》— ${localParts.join('，')}`;
    }
    const title = String(item.title).replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    const target = String(item.target).replace(/\)/g, '%29');
    if (item.evidence_eligible === false) {
      return `${n}. [${title}](${target})${style.kind === 'labeled' ? ` — 编号 ${markerOf(style, n)}` : ''}`;
    }
    const suffixParts = [item.site, item.published_at, ...(style.kind === 'labeled' ? [`编号 ${markerOf(style, n)}`] : [])].filter(Boolean);
    return `${n}. [${title}](${target})${suffixParts.length ? ` — ${suffixParts.join('，')}` : ''}`;
  });
  const report = `${body}\n\n## 参考文献\n\n正文事实仅由已核验来源支撑；未在正文引用的条目是检索参考资料，不代表已核验或采纳其内容。\n\n${references.join('\n')}\n`;
  await writeFile(resolve(workspace, '50-final-report.md'), report, 'utf8');
  const artifact = await artifactInfo('50-final-report.md');
  state.execution.writing_part_receipts = Object.fromEntries(batches.map((batch) => [batch.segment, { sha256: parts[batch.segment].sha256, chars: parts[batch.segment].chars }]));
  delete state.execution.writing_parts;
  state.execution.report_assembly = { assembled_at: now(), batch_count: batches.length, artifact };
  state.execution.events.push({ sequence: nextSequence(state), event: 'assembled', node: 'writing', artifacts: [artifact], at: now() });
  await save(state);
  process.stdout.write(`已按大纲顺序组装 ${batches.length} 个写作批次：50-final-report.md\n`);
  process.exit(0);
}
if (command === 'validate') {
  for (const node of ['intent', 'planning', 'outline', 'writing']) if (!completed(state, node)) throw new Error(`DAG 必经节点未完成：${node}`);
  if (!completed(state, 'local_research') && !completed(state, 'web_research')) throw new Error('至少要完成一个真实研究节点');
  if (state.execution.route?.local_required && !completed(state, 'local_research')) throw new Error('路由要求本地研究，但节点未完成');
  if (state.execution.route?.web_required && !completed(state, 'web_research')) throw new Error('路由要求网络研究，但节点未完成');
  const writingEvents = events(state).filter((event) => event.event === 'completed' && event.node === 'writing');
  const plannedSegments = state.outline?.writing_plan?.batches?.map((batch) => batch.segment) || [];
  if (!plannedSegments.length || plannedSegments.some((segment) => !writingEvents.some((event) => event.segment === segment))) throw new Error('并非所有 writing_plan 批次都已完成');
  if (writingEvents.length !== plannedSegments.length) throw new Error('写作批次存在遗漏、重复或计划外执行');
  if (!events(state).some((event) => event.event === 'assembled' && event.node === 'writing' && event.artifacts?.some((artifact) => artifact.path === '50-final-report.md'))) throw new Error('写作阶段尚未确定性组装 50-final-report.md');
  process.stdout.write(`deepinsight DAG validation passed: ${events(state).filter((event) => event.event === 'completed').length} completed Task events\n`);
  process.exit(0);
}
throw new Error(`未知命令：${command}`);
