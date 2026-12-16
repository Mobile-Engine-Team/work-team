#!/usr/bin/env node

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node build-writing-context.mjs <workspace_dir>');
const readText = async (name) => (await readFile(resolve(workspace, name), 'utf8')).replace(/^\uFEFF/, '');
const readJson = async (name) => JSON.parse(await readText(name));
const files = await readdir(workspace);

const rawOutline = await readJson('10-outline.json');
const outline = rawOutline.outline || rawOutline;
const plan = await readJson('11-writing-plan.json');
const requirements = await readJson('01-requirements.json');
const sources = files.includes('04-sources.json') ? await readJson('04-sources.json') : { sources: [] };
const claimsToAvoid = [];

const cards = [];
for (const name of files.filter((item) => /^05-(?:local|web)-findings-\d+\.meta\.json$/.test(item)).sort()) {
  const meta = await readJson(name);
  for (const claim of meta.claims_to_avoid || []) claimsToAvoid.push(claim);
  for (const card of meta.evidence_cards || []) cards.push({ ...card, artifact: name });
  for (const fact of meta.facts || []) cards.push({
    claim: fact.statement || fact.fact,
    supports: fact.requirement_ids || [],
    source_refs: fact.source_ids || [],
    evidence: fact.original_quote || fact.context || '',
    risk: fact.risk || 'normal', artifact: name,
  });
  for (const source of meta.verified_sources || []) cards.push({
    claim: source.title,
    supports: source.requirement_ids || [],
    source_refs: [source.url],
    evidence: source.excerpt,
    risk: source.evidence_scope === 'full_claim_support' ? 'high_value' : 'context_only',
    verification_status: source.verification_status,
    evidence_scope: source.evidence_scope,
    artifact: name,
  });
  for (const fact of meta.quantitative_facts || []) cards.push({
    claim: [fact.entity, fact.metric, fact.period, fact.value, fact.unit].filter((value) => value !== undefined && value !== '').join(' '),
    supports: fact.requirement_ids || [],
    source_refs: fact.source_ids || (fact.source_url ? [fact.source_url] : []),
    evidence: fact.context || '',
    risk: 'high_value', artifact: name,
  });
}

const allSections = outline.sections || [];
const flattenSections = allSections.flatMap((section) => [section, ...(section.subsections || [])]);
const normalize = (value) => String(value || '').trim();
const sectionMatches = (section, filters) => {
  const number = normalize(section.subsection_number || section.section_number) || '摘要';
  return filters.some((filter) => number === filter || number.startsWith(`${filter}.`) || filter.startsWith(`${number}.`));
};
const dedupe = (items) => {
  const seen = new Set();
  return items.filter((item) => {
    const key = JSON.stringify([item.claim, item.source_refs]);
    if (!item.claim || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
const maxBytes = 65536;

for (const batch of plan.batches || []) {
  const filters = (batch.section_filter || []).map(normalize);
  const sections = flattenSections.filter((section) => sectionMatches(section, filters));
  const requirementIds = new Set(sections.flatMap((section) => section.requirement_mapping || []));
  const evidenceRefs = new Set(sections.flatMap((section) => section.evidence_sources || []));
  let selected = cards.filter((card) =>
    (card.supports || []).some((id) => requirementIds.has(id))
    || (card.source_refs || []).some((ref) => evidenceRefs.has(ref))
    || (card.usable_for || []).some((number) => filters.includes(normalize(number)))
  );
  if (!selected.length) selected = cards.filter((card) => card.risk === 'high_value');
  selected = dedupe(selected).slice(0, 80);

  const context = {
    schema_version: 1,
    mode: 'section_scoped_writing_context',
    batch_index: batch.batch_index,
    batch_count: plan.batch_count,
    section_filter: filters,
    batch_target_words: batch.batch_target_words,
    sections,
    requirements: (requirements.must_cover || []).filter((item) => requirementIds.size === 0 || requirementIds.has(item.id)),
    claims_to_avoid: [...new Set(claimsToAvoid)],
    source_registry: sources.sources || [],
    evidence_cards: selected,
    continuity: {
      report_title: outline.title || '',
      research_focus: outline.research_focus || '',
      prior_batch_summary: '',
    },
  };
  const fileName = `12-writing-context-${String(batch.batch_index).padStart(2, '0')}.json`;
  let output = `${JSON.stringify(context, null, 2)}\n`;
  while (Buffer.byteLength(output) > maxBytes && context.evidence_cards.length > 8) {
    context.evidence_cards.pop();
    output = `${JSON.stringify(context, null, 2)}\n`;
  }
  if (Buffer.byteLength(output) > maxBytes) throw new Error(`${fileName} 超过 ${maxBytes} bytes，需进一步收缩大纲或证据`);
  await writeFile(resolve(workspace, fileName), output, 'utf8');
}

process.stdout.write(`章节写作上下文已生成：${plan.batch_count} 个批次，只携带各章相关证据\n`);
