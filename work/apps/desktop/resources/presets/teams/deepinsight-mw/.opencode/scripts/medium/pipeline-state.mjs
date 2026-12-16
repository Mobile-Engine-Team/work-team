#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [command, workspaceArg, ...args] = process.argv.slice(2);
if (!command || !workspaceArg) throw new Error('用法：node pipeline-state.mjs <init|route|start|complete|fail|skip|validate> <workspace_dir> [...]');
const workspace = resolve(workspaceArg);
const tracePath = resolve(workspace, '00-execution-trace.json');
const contract = JSON.parse(await readFile(fileURLToPath(new URL('../../pipeline/medium/deepinsight-dag.json', import.meta.url)), 'utf8'));
const policies = contract.execution_policy;
const nodes = new Map(contract.nodes.map((node) => [node.node, node]));
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async (path) => stat(path).then((info) => info.isFile() && info.size > 0, () => false);
const load = async () => readJson(tracePath).catch(() => { throw new Error('缺少 00-execution-trace.json；必须先执行 init'); });
const save = async (state) => writeFile(tracePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
const now = () => new Date().toISOString();
const nextSequence = (state) => (state.events.at(-1)?.sequence || 0) + 1;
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
const sameExecution = (a, b) => a.node === b.node && a.round === b.round && a.attempt === b.attempt && (a.batch || 0) === (b.batch || 0);
const activeExecutions = (state) => state.events.filter((event) => event.event === 'started' &&
  !state.events.some((later) => later.sequence > event.sequence && sameExecution(later, event) && ['completed', 'failed'].includes(later.event))
);
const active = (state, target) => activeExecutions(state).findLast((event) => !target || sameExecution(event, target));
const completedEvents = (state, node, round) => state.events.filter((event) => event.event === 'completed' && event.node === node && (round === undefined || event.round === round));
const nodeCompleted = (state, node, round) => {
  const events = completedEvents(state, node, round);
  if (node !== 'writing') return events.length > 0;
  if (events.some((event) => !event.batch_count)) return true;
  const batchCount = Math.max(0, ...events.map((event) => event.batch_count || 0));
  return batchCount > 0 && Array.from({ length: batchCount }, (_, index) => index + 1).every((batch) => events.some((event) => event.batch === batch && event.batch_count === batchCount));
};
const latestCompleted = (state, node) => completedEvents(state, node).at(-1);
const parseBatch = (token) => {
  if (!token) return {};
  const match = /^batch=(\d+)\/(\d+)$/.exec(token);
  if (!match) throw new Error('batch 参数格式必须为 batch=N/M');
  const batch = positive(match[1], 'batch');
  const batch_count = positive(match[2], 'batch_count');
  if (batch > batch_count) throw new Error('batch 不能大于 batch_count');
  return { batch, batch_count };
};
const artifactInfo = async (relativePath) => {
  const path = resolve(workspace, relativePath);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size === 0) throw new Error(`Task 产物缺失或为空：${relativePath}`);
  const data = await readFile(path);
  return { path: relativePath, size_bytes: info.size, sha256: createHash('sha256').update(data).digest('hex') };
};

const validateResearchRound2 = async (node) => {
  const webMeta = await readJson(resolve(workspace, '05-web-findings-1.meta.json')).catch(() => null);
  const localMeta = await readJson(resolve(workspace, '05-local-findings-1.meta.json')).catch(() => null);
  const gaps = [...(webMeta?.blocking_p0_gaps || []), ...(localMeta?.blocking_p0_gaps || [])];
  if (gaps.length === 0) throw new Error('第二轮研究只允许处理第一轮研究员自评确认的 P0 关键缺口');
  const own = node === 'web_research' ? webMeta : localMeta;
  const key = node === 'web_research' ? 'follow_up_web_queries' : 'follow_up_local_queries';
  const ownFollowUps = own?.[key] || [];
  if (!Array.isArray(ownFollowUps) || ownFollowUps.length === 0 || ownFollowUps.length > policies.research.round_2_max_queries) {
    throw new Error(`第二轮 ${key} 必须包含 1-${policies.research.round_2_max_queries} 个定向问题`);
  }
  const combined = [...(webMeta?.follow_up_web_queries || []), ...(localMeta?.follow_up_local_queries || [])];
  if (combined.length > policies.research.round_2_max_queries) throw new Error(`本地与网络补充合计不得超过 ${policies.research.round_2_max_queries} 个`);
};

const validateWebArtifact = async (paths, round) => {
  const rawName = paths.find((path) => /^05-web-search-raw-\d+\.json$/.test(path));
  const metaName = paths.find((path) => /^05-web-findings-\d+\.meta\.json$/.test(path));
  if (!rawName || !metaName) throw new Error('web_research 必须登记搜索 raw 和 findings 元数据');
  const rawInfo = await stat(resolve(workspace, rawName));
  if (rawInfo.size > policies.intermediate_outputs.raw_search_max_bytes) throw new Error('搜索 raw 超过 medium 版大小上限');
  const raw = await readJson(resolve(workspace, rawName));
  if (raw.trust_policy !== 'provider_standard_fields_are_accepted_without_webfetch' || raw.stats?.webfetch_calls !== 0) throw new Error('网络研究必须采用搜索标准字段直用且禁止 webfetch');
  const info = await stat(resolve(workspace, metaName));
  if (info.size > policies.intermediate_outputs.research_meta_max_bytes) throw new Error('网络研究元数据超过 medium 版大小上限');
  const meta = await readJson(resolve(workspace, metaName));
  const runs = meta.execution_summary?.query_runs;
  if (!Array.isArray(runs) || runs.length === 0) throw new Error('网络研究必须登记 execution_summary.query_runs');
  const expectedItems = round === 1 ? (await readJson(resolve(workspace, '03-plan.json'))).web_queries : (await readJson(resolve(workspace, '05-web-findings-1.meta.json'))).follow_up_web_queries;
  const expected = (expectedItems || []).map((item) => typeof item === 'string' ? item : item.query).filter(Boolean);
  const maxQueries = round === 1 ? policies.web_research.round_1_max_queries : policies.research.round_2_max_queries;
  if (!Array.isArray(expected) || expected.length === 0 || expected.length > maxQueries) throw new Error(`第 ${round} 轮网络查询必须为 1-${maxQueries} 个`);
  const actual = runs.map((run) => run.query);
  if (new Set(actual).size !== actual.length || expected.some((query) => !actual.includes(query)) || actual.some((query) => !expected.includes(query))) {
    throw new Error('网络研究必须逐项执行计划查询，不能遗漏、追加或近义重复');
  }
  const allowed = new Set(policies.web_research.allowed_engines);
  if (meta.collection_mode !== 'direct_search_then_single_synthesis' || meta.execution_summary?.search_source !== 'mobilework_search' || meta.execution_summary?.model_synthesis_passes !== 1 || meta.execution_summary?.webfetch_calls !== 0) {
    throw new Error('网络研究必须通过宿主 mobilework_search 直接检索并只做一次统一提炼');
  }
  const maxQueriesForSearch = round === 1 ? policies.web_research.round_1_max_queries : policies.research.round_2_max_queries;
  if (!Number.isInteger(meta.execution_summary?.search_calls) || meta.execution_summary.search_calls < 1 || meta.execution_summary.search_calls > maxQueriesForSearch || meta.execution_summary.search_calls !== runs.length) {
    throw new Error('网络研究 search_calls 必须与执行的查询数一致且在允许范围内');
  }
  for (const run of runs) {
    if (!Array.isArray(run.engines_used) || run.engines_used.length !== 1 || run.engines_used.length > policies.web_research.max_unique_engines_per_query) throw new Error(`查询「${run.query}」搜索路径无效`);
    if (new Set(run.engines_used).size !== run.engines_used.length || run.engines_used.some((engine) => !allowed.has(engine))) throw new Error(`查询「${run.query}」使用了禁用或重复的搜索引擎`);
    if (!Array.isArray(run.provider_calls) || run.provider_calls.length !== run.engines_used.length) throw new Error(`查询「${run.query}」缺少搜索工具执行收据`);
  }
  const serialized = JSON.stringify(meta);
  if (/bocha/i.test(serialized)) throw new Error('MW Medium 禁止使用已到期的博查搜索');
  if (!Array.isArray(meta.blocking_p0_gaps) || !Array.isArray(meta.claims_to_avoid) || !Array.isArray(meta.follow_up_web_queries)) throw new Error('网络研究 meta 缺少研究员自评字段（blocking_p0_gaps/claims_to_avoid/follow_up_web_queries）');
  if (round === 2 && meta.follow_up_web_queries.length > 0) throw new Error('第二轮后必须收敛，不得再计划补查');
  for (const source of meta.verified_sources || []) {
    if (!allowed.has(source.engine)) throw new Error(`正式来源使用了未允许的搜索引擎：${source.engine || '(empty)'}`);
    if (!/^https?:\/\//i.test(String(source.url || '')) || String(source.title || '').trim().length < 4 || String(source.excerpt || '').trim().length < 20) throw new Error('正式来源缺少 URL、真实标题或紧凑证据摘要');
    if (source.verification_status !== 'search_payload_admitted' || source.evidence_scope !== 'full_claim_support') throw new Error('正式来源必须是搜索标准字段直用');
  }
};

if (command === 'init') {
  await save({ schema_version: 3, pipeline: contract.pipeline, orchestrator: 'deepinsight-medium', created_at: now(), status: 'initialized', route: null, events: [] });
  process.stdout.write('MW Medium DAG 已初始化\n');
  process.exit(0);
}

const state = await load();
if (command === 'route') {
  const [mode, hasLocal, localRequired, webRequired] = args;
  if (!nodeCompleted(state, 'planning')) throw new Error('必须先完成 planning 才能固化研究路由');
  if (!['internal', 'hybrid', 'external'].includes(mode)) throw new Error('研究模式必须是 internal、hybrid 或 external');
  state.route = { research_mode: mode, has_local_files: bool(hasLocal, 'has_local_files'), local_required: bool(localRequired, 'local_required'), web_required: bool(webRequired, 'web_required'), set_at: now() };
  state.status = 'plan_ready_for_research';
  await save(state);
  process.stdout.write('研究路由已固化，计划非阻塞展示后进入研究\n');
  process.exit(0);
}
if (command === 'skip') {
  const [node, ...reasonParts] = args;
  if (!['local_research', 'web_research'].includes(node)) throw new Error('只允许跳过不适用的条件研究节点；visualization 必须真实尝试一次');
  state.events.push({ sequence: nextSequence(state), event: 'skipped', node, reason: reasonParts.join(' ') || 'not applicable', at: now() });
  await save(state);
  process.stdout.write(`已记录跳过 ${node}\n`);
  process.exit(0);
}
if (command === 'start') {
  const [nodeName, agent, attemptValue, roundValue, batchToken] = args;
  const node = nodes.get(nodeName);
  if (!node || node.agent !== agent) throw new Error(`${nodeName} 必须通过 Task 调用 ${node?.agent || '已登记 Agent'}`);
  const attempt = positive(attemptValue, 'attempt');
  const round = positive(roundValue, 'round');
  const batch = parseBatch(batchToken);
  if (attempt > policies.max_attempts_per_round) throw new Error('MW Medium 每轮只允许一次模型尝试；失败后走降级或保留 workspace');
  if (round > node.max_rounds) throw new Error(`${nodeName} 最多允许 ${node.max_rounds} 个业务轮次`);
  if (nodeName === 'visualization' && state.events.some((event) => event.node === 'visualization' && event.event === 'started')) {
    throw new Error('visualization 只允许一次真实 Task 尝试，不能重试或重复调用');
  }
  const running = activeExecutions(state);
  if (running.length) {
    const parallelWriting = nodeName === 'writing' && running.every((event) => event.node === 'writing') && batch.batch && !running.some((event) => event.batch === batch.batch);
    if (!parallelWriting || running.length >= policies.writing.max_parallel_batches) throw new Error(`仍有未结束 Task：${running.map((event) => `${event.node}${event.batch ? `#${event.batch}` : ''}`).join(', ')}`);
  }
  if (state.events.filter((event) => event.event === 'started').length >= policies.max_total_task_starts) throw new Error('超过 MW Medium Task 启动总预算');
  if (nodeName === 'intent') {
    if (!(await exists(resolve(workspace, '01-safety.json')))) throw new Error('intent 前必须完成轻量安全关键词检查');
    const safety = await readJson(resolve(workspace, '01-safety.json'));
    if (safety.is_safe !== true) throw new Error('轻量安全检查未通过');
  }
  if (nodeName === 'planning' && !nodeCompleted(state, 'intent')) throw new Error('尚未完成：intent');
  if (['local_research', 'web_research'].includes(nodeName)) {
    if (round === 2) await validateResearchRound2(nodeName);
  }
  if (nodeName === 'outline') {
    const researchEvents = state.events.filter((event) => ['local_research', 'web_research'].includes(event.node) && event.event === 'completed');
    if (!researchEvents.length) throw new Error('尚未完成：研究节点');
    const lastRound = Math.max(...researchEvents.map((event) => event.round));
    if (lastRound === 1) {
      const webMeta = researchEvents.some((event) => event.node === 'web_research') ? await readJson(resolve(workspace, '05-web-findings-1.meta.json')).catch(() => null) : null;
      const localMeta = researchEvents.some((event) => event.node === 'local_research') ? await readJson(resolve(workspace, '05-local-findings-1.meta.json')).catch(() => null) : null;
      const gaps = [...(webMeta?.blocking_p0_gaps || []), ...(localMeta?.blocking_p0_gaps || [])];
      const followUps = [...(webMeta?.follow_up_web_queries || []), ...(localMeta?.follow_up_local_queries || [])];
      if (gaps.length > 0 && followUps.length > 0) throw new Error('第一轮仍有 P0 定向补缺计划，不能提前进入大纲');
    }
  }
  if (nodeName === 'writing') {
    if (!nodeCompleted(state, 'outline')) throw new Error('尚未完成：outline');
    const index = batch.batch || 1;
    const contextName = `12-writing-context-${String(index).padStart(2, '0')}.json`;
    if (!(await exists(resolve(workspace, contextName)))) throw new Error(`writing 前必须生成章节上下文 ${contextName}`);
  }
  if (nodeName === 'visualization') {
    if (!nodeCompleted(state, 'writing') || !(await exists(resolve(workspace, '23-reference-state.json')))) throw new Error('visualization 必须在完整写作和引用后处理后执行');
  }
  state.events.push({ sequence: nextSequence(state), event: 'started', node: nodeName, agent, task_tool: 'Task', attempt, round, ...batch, at: now() });
  state.status = 'running';
  await save(state);
  process.stdout.write(`已登记 Task 开始：${nodeName}\n`);
  process.exit(0);
}
if (command === 'fail') {
  const [node, agent, attemptValue, roundValue, maybeBatch, ...rest] = args;
  const batchMode = /^batch=/.test(maybeBatch || '');
  const batch = batchMode ? parseBatch(maybeBatch) : {};
  const reason = batchMode ? rest : [maybeBatch, ...rest].filter(Boolean);
  const target = { node, agent, attempt: Number(attemptValue), round: Number(roundValue), ...batch };
  const current = active(state, target);
  if (!current || !sameExecution(current, target)) throw new Error('没有匹配的活动 Task');
  state.events.push({ sequence: nextSequence(state), event: 'failed', node, agent, task_tool: 'Task', attempt: Number(attemptValue), round: Number(roundValue), batch: current.batch, batch_count: current.batch_count, reason: reason.join(' '), at: now() });
  state.status = node === 'visualization' ? 'visualization_fallback_required' : 'failed_recoverable';
  await save(state);
  process.stdout.write(`已记录 Task 失败：${node}\n`);
  process.exit(0);
}
if (command === 'complete') {
  const [nodeName, agent, attemptValue, roundValue, maybeBatch, ...rest] = args;
  const batchMode = /^batch=/.test(maybeBatch || '');
  const batch = batchMode ? parseBatch(maybeBatch) : {};
  const paths = batchMode ? rest : [maybeBatch, ...rest].filter(Boolean);
  const current = active(state, { node: nodeName, attempt: Number(attemptValue), round: Number(roundValue), ...batch });
  if (!current || !sameExecution(current, { node: nodeName, attempt: Number(attemptValue), round: Number(roundValue), ...batch })) throw new Error('没有匹配的活动 Task');
  const node = nodes.get(nodeName);
  for (const path of paths) if (!(node.artifact_patterns || []).some((pattern) => new RegExp(pattern).test(path))) throw new Error(`${nodeName} 登记了不属于该节点的产物：${path}`);
  if (nodeName === 'web_research') await validateWebArtifact(paths, Number(roundValue));
  if (nodeName === 'outline') {
    const artifact = paths.find((path) => path === '10-outline.json');
    const info = await stat(resolve(workspace, artifact));
    if (info.size > policies.intermediate_outputs.outline_max_bytes) throw new Error('大纲输出超过 MW Medium 上限');
    const raw = await readJson(resolve(workspace, artifact));
    const outline = raw.outline || raw;
    if (Number(outline.target_word_count || 0) > policies.target_word_count_max) throw new Error(`报告目标字数不能超过 ${policies.target_word_count_max}`);
  }
  if (nodeName === 'visualization') {
    if (!paths.includes('20-report.visual.json') || !paths.includes('30-report.html')) {
      throw new Error('visualization 必须登记 20-report.visual.json 与渲染完成的 30-report.html');
    }
    const visual = await readJson(resolve(workspace, '20-report.visual.json'));
    if (!Array.isArray(visual.sections) || visual.sections.length === 0) throw new Error('visualization 必须输出非空 sections');
    const blocks = visual.sections.flatMap((section) => Array.isArray(section.blocks) ? section.blocks : []);
    const markdownBlocks = blocks.filter((block) => block.type === 'markdown');
    if (!markdownBlocks.length || markdownBlocks.some((block) => !/^__(?:ABSTRACT|CH\d+_\d+)__$/.test(String(block.content || '').trim()))) {
      throw new Error('visualization 的 markdown block 必须全部使用正文占位符');
    }
    const figures = blocks.filter((block) => ['chart', 'timeline'].includes(block.type));
    if (figures.length > policies.visualization.figure_target_max) throw new Error(`MW Medium 最多允许 ${policies.visualization.figure_target_max} 幅图形`);
    if (figures.length === 0 && !String(visual.figure_shortfall_reason || '').trim()) throw new Error('visualization 未生成图形时必须在顶层 figure_shortfall_reason 说明原因');
  }
  const artifacts = await Promise.all(paths.map(artifactInfo));
  state.events.push({ sequence: nextSequence(state), event: 'completed', node: nodeName, agent, task_tool: 'Task', attempt: Number(attemptValue), round: Number(roundValue), ...batch, artifacts, at: now() });
  state.status = 'running';
  await save(state);
  process.stdout.write(`已登记 Task 完成：${nodeName}\n`);
  process.exit(0);
}
if (command === 'validate') {
  const mandatory = ['intent', 'planning', 'outline', 'writing'];
  for (const node of mandatory) if (!nodeCompleted(state, node)) throw new Error(`DAG 必经节点未完成：${node}`);
  if (!nodeCompleted(state, 'local_research') && !nodeCompleted(state, 'web_research')) throw new Error('至少要完成一个真实研究节点');
  if (state.route?.local_required && !nodeCompleted(state, 'local_research')) throw new Error('路由要求本地研究，但节点未完成');
  if (state.route?.web_required && !nodeCompleted(state, 'web_research')) throw new Error('路由要求网络研究，但节点未完成');
  const visualizationTerminal = state.events.findLast((event) => event.node === 'visualization' && ['completed', 'failed'].includes(event.event));
  if (!visualizationTerminal) throw new Error('DAG 必经节点未形成终态：visualization 必须真实尝试一次，成功或失败后降级均可');
  const researchEvents = state.events.filter((event) => ['local_research', 'web_research'].includes(event.node) && event.event === 'completed');
  const finalRound = Math.max(0, ...researchEvents.map((event) => event.round));
  const unresolved = [];
  for (const name of finalRound > 0 ? [`05-web-findings-${finalRound}.meta.json`, `05-local-findings-${finalRound}.meta.json`] : []) {
    const meta = await readJson(resolve(workspace, name)).catch(() => null);
    for (const gap of meta?.blocking_p0_gaps || []) unresolved.push(gap);
  }
  state.status = 'dag_delivered_light';
  state.completed_at = now();
  state.unresolved_p0_gaps = unresolved;
  await save(state);
  process.stdout.write(`MW Medium DAG validation passed: ${state.events.filter((event) => event.event === 'completed').length} completed Task events\n`);
  process.exit(0);
}
throw new Error(`未知命令：${command}`);
