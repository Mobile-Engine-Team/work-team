#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { normalizeOutputFormat } from '../shared/citation-style.mjs';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node build-requirements.mjs <workspace_dir>');
const intent = JSON.parse(await readFile(resolve(workspace, '02-intent.json'), 'utf8'));
const input = JSON.parse(await readFile(resolve(workspace, '00-input.json'), 'utf8'));
if (!Array.isArray(intent.must_cover) || intent.must_cover.length === 0 || intent.must_cover.length > 12) throw new Error('intent.must_cover 必须包含 1-12 条要求');
const seen = new Set();
const mustCover = intent.must_cover.map((item, index) => {
  const id = `REQ-${String(index + 1).padStart(3, '0')}`;
  const requirement = String(item.requirement || '').trim();
  if (!requirement || seen.has(requirement)) throw new Error('要求不得为空或重复');
  seen.add(requirement);
  return { id, requirement, priority: item.priority === 'P0' ? 'P0' : item.priority === 'P2' ? 'P2' : 'P1', source_text: String(item.source_text || '').trim().slice(0, 180) };
});
const artifact = {
  schema_version: 2,
  research_topic: intent.research_topic,
  research_mode: intent.research_mode,
  must_cover: mustCover,
  // 输出格式契约（引用标记样式 numeric/labeled、前缀、零填充与章节标题覆盖）由 intent
  // 提取、在此单点规范化；postprocess 与 validate-run 只读不写。不支持的格式抛错，
  // 由 intent 阶段向用户澄清，不静默降级为数字样式。
  output_format: normalizeOutputFormat(intent.output_format),
  output_requirements: intent.output_requirements || ['Markdown', 'HTML'],
  constraints: intent.constraints || [],
  prohibited: intent.prohibited || [],
  audience: intent.audience || '',
  source_of_truth: '00-input.json',
  original_request_preserved: Boolean(input.topic),
};
await writeFile(resolve(workspace, '01-requirements.json'), `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
process.stdout.write(`需求台账已确定性生成：${mustCover.length} 条\n`);
