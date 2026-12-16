#!/usr/bin/env node

import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [workspaceArg, roundArg] = process.argv.slice(2);
if (!workspaceArg || !['1', '2'].includes(roundArg)) throw new Error('用法：node finalize-web-research.mjs <workspace_dir> <1|2>');
const workspace = resolve(workspaceArg);
const round = Number(roundArg);
const readJson = async (name) => JSON.parse((await readFile(resolve(workspace, name), 'utf8')).replace(/^\uFEFF/, ''));
const clean = (value, max = 1000) => String(value || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const rawName = `05-web-search-raw-${round}.json`;
const metaName = `05-web-findings-${round}.meta.json`;
const raw = await readJson(rawName);
const draft = await readJson(metaName);
if (Number(raw.round) !== round || raw.trust_policy !== 'provider_standard_fields_are_accepted_without_webfetch') throw new Error('搜索原始产物契约不匹配');
if (raw.stats?.webfetch_calls !== 0) throw new Error('MW Medium 快速检索禁止 webfetch');
if (Number(draft.round) !== round) throw new Error(`研究员自评 meta 轮次不匹配：期望 ${round}`);
const rawSources = new Map((raw.sources || []).map((source) => [source.url, source]));
const points = draft.evidence_points || [];
if (!Array.isArray(points) || points.length < 1 || points.length > 24) throw new Error('统一提炼必须包含 1-24 个 evidence_points');
if (!Array.isArray(draft.requirement_coverage)) throw new Error('研究员自评缺少 requirement_coverage');
if (!Array.isArray(draft.evidence_gaps) || !Array.isArray(draft.claims_to_avoid) || !Array.isArray(draft.blocking_p0_gaps)) throw new Error('研究员自评缺少 evidence_gaps/claims_to_avoid/blocking_p0_gaps');
const followUps = draft.follow_up_web_queries || [];
if (!Array.isArray(followUps)) throw new Error('follow_up_web_queries 必须是数组');
if (round === 2 && followUps.length > 0) throw new Error('第二轮后必须收敛，follow_up_web_queries 应为空');
if (followUps.length > 3) throw new Error('follow_up_web_queries 最多 3 个');
if (draft.blocking_p0_gaps.length === 0 && followUps.length > 0) throw new Error('无 P0 缺口时不得计划补查');

const evidenceCards = points.map((point, index) => {
  const refs = [...new Set(point.source_refs || [])].slice(0, 3);
  if (!clean(point.claim, 400) || refs.length === 0 || refs.some((url) => !rawSources.has(url))) throw new Error(`evidence_points[${index}] 含空主张或未登记 URL`);
  return {
    claim: clean(point.claim, 400),
    supports: [...new Set(point.supports || point.requirement_ids || [])],
    source_refs: refs,
    evidence: clean(point.reasoning || point.evidence || '', 500),
    risk: point.confidence === 'low' ? 'caveated' : 'high_value',
    confidence: ['high', 'medium', 'low'].includes(point.confidence) ? point.confidence : 'medium',
    conflict_note: clean(point.conflict_note, 240),
  };
});
const cited = new Set(evidenceCards.flatMap((card) => card.source_refs));
const chosen = [...rawSources.values()].filter((source) => cited.has(source.url));
for (const source of raw.sources || []) {
  if (chosen.length >= 30) break;
  if (!cited.has(source.url)) chosen.push(source);
}
const verifiedSources = chosen.map((source) => ({
  url: source.url,
  title: clean(source.title, 220),
  site: clean(source.site, 120),
  published_at: '',
  excerpt: clean(source.content, 360),
  query: clean(source.queries?.[0], 500),
  requirement_ids: source.requirement_ids || [],
  engine: source.engines?.[0] || '',
  verification_status: 'search_payload_admitted',
  evidence_scope: 'full_claim_support',
  admission_reason: '搜索服务返回完整标题、URL、站点与内容字段，MW Medium 按用户确认的快速检索策略直接采用',
}));
const queryRuns = (raw.queries || []).map((query) => ({
  query: query.query,
  requirement_ids: query.requirement_ids || [],
  priority: 'P0',
  engines_used: (query.engines || []).filter((item) => item.status === 'completed').map((item) => item.engine),
  provider_calls: query.engines || [],
  stop_reason: 'capture_completed',
}));
const meta = {
  schema_version: 1,
  source_schema_version: 3,
  round,
  collection_mode: 'direct_search_then_single_synthesis',
  search_source: 'mobilework_search',
  raw_search_artifact: rawName,
  evidence_cards: evidenceCards,
  requirement_coverage: draft.requirement_coverage,
  verified_sources: verifiedSources,
  evidence_gaps: draft.evidence_gaps,
  claims_to_avoid: draft.claims_to_avoid,
  blocking_p0_gaps: draft.blocking_p0_gaps,
  follow_up_web_queries: followUps,
  is_sufficient: draft.is_sufficient === true,
  qualified_reference_sources: [],
  quantitative_facts: [],
  execution_summary: {
    stop_reason: 'planned_queries_completed',
    search_source: 'mobilework_search',
    search_calls: queryRuns.length,
    model_synthesis_passes: 1,
    webfetch_calls: 0,
    query_runs: queryRuns,
  },
};
const metaOutput = `${JSON.stringify(meta, null, 2)}\n`;
if (Buffer.byteLength(metaOutput) > 49152) throw new Error(`统一研究元数据超出 48KB：${Buffer.byteLength(metaOutput)} bytes`);
await writeFile(resolve(workspace, metaName), metaOutput, 'utf8');
const rawSize = (await stat(resolve(workspace, rawName))).size;
process.stdout.write(`网络研究已确定性收敛：mobilework_search 检索 ${queryRuns.length} 次，${verifiedSources.length} 个来源，${evidenceCards.length} 个统一证据点，P0 缺口 ${draft.blocking_p0_gaps.length} 个，raw=${rawSize} bytes\n`);
