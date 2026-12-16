#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

node --check .opencode/scripts/runtime.mjs
node --test .opencode/tests/test-runtime.mjs
node --check .opencode/skills/report-render/scripts/render-report.mjs
node --check .opencode/skills/report-render/scripts/export-report-pdf.mjs
node --check .opencode/skills/report-render/chart-builder/scripts/build-charts.mjs
node --check .opencode/skills/report-render/report-pdf/scripts/export-report-pdf.mjs

# Manifest / DAG / model inheritance contract
node --input-type=module <<'JS'
import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const manifest=JSON.parse(await readFile('expert.json','utf8'));
const dag=JSON.parse(await readFile('.opencode/pipeline/deepinsight-dag.json','utf8'));
const files=await readdir('.opencode/agents');
assert.equal(manifest.slug,'deepinsight-zyzx-mw-light');
assert.equal(manifest.type,'team');
assert.equal(manifest.primary_agent.mode,'primary');
assert.equal(manifest.primary_agent.id,dag.layer_1.agent);
assert.equal(dag.layer_1.mode,'primary');
assert.equal(dag.pipeline,'deepinsight-zyzx-mw-light');
assert.equal(dag.execution_policy.default_network,false);
assert.deepEqual(dag.execution_policy.delivery,['markdown','html','pdf']);
assert.equal(dag.execution_policy.final_artifact,'50-final-report.md');
assert.equal(dag.execution_policy.html_artifact,'30-report.html');
assert.equal(dag.execution_policy.pdf_artifact,'30-report.pdf');
assert.equal(dag.execution_policy.pdf_failure_policy,'degrade_to_markdown_html_with_recorded_reason');
assert.equal(dag.execution_policy.visualization_agent,true);
const viz=dag.nodes.find((node)=>node.node==='visualization');
if(!viz||viz.agent!=='zyzx-viz'||viz.failure_allows_fallback!==true)throw new Error('visualization thin-shell node mismatch');
if(!dag.edges.some(([a,b])=>a==='markdown_assembly'&&b==='visualization'))throw new Error('missing assembly→visualization edge');
assert.equal(dag.execution_policy.model_overrides,false);
assert.deepEqual(dag.execution_policy.web_research.allowed_engines,['mobilework_search']);
assert.equal(dag.execution_policy.web_research.provider,'mobilework_search');
assert.equal(dag.execution_policy.web_research.webfetch_calls,0);
assert.equal(dag.execution_policy.web_research.max_rounds,1);
assert.equal(manifest.subagents.length,7);
const vizEntry=manifest.subagents.find((entry)=>entry.id==='zyzx-viz');
if(!vizEntry)throw new Error('missing zyzx-viz subagent');
if(manifest.skills[0]?.name!=='report-render'||manifest.skills[0]?.edit_policy!=='preserved')throw new Error('report-render skill not declared');
for(const entry of manifest.subagents){
  const text=await readFile(`.opencode/agents/${entry.id}.md`,'utf8');
  assert(!/^model:/m.test(text));
  assert(new RegExp(`^mode: ${entry.id===manifest.primary_agent.id?'primary':'subagent'}$`,'m').test(text));
  if(entry.hidden)assert(/^hidden: true$/m.test(text));
}
assert.equal(files.length,8);
assert.equal(dag.execution_policy.synthesis_mode,'parallel');
assert.equal(dag.execution_policy.max_attempts_per_segment,1);
assert.equal(dag.execution_policy.completed_stage_replay,false);
assert.equal(dag.execution_policy.failure_policy,'single_pass_local_repair_then_partial_forward');
assert.equal(dag.execution_policy.host_timeout_required_for_blocking_tasks,false);
assert.equal(dag.execution_policy.consolidation_mode,'planning_decides');
assert.equal(dag.execution_policy.writing_dispatch,'parallel_multi_chapter_batches');
assert.equal(dag.execution_policy.task_advisory_seconds.outline,null);
assert.equal(dag.execution_policy.task_advisory_seconds.writing,null);
assert(dag.edges.some(([a,b])=>a==='local_research'&&b==='outline'));
assert(dag.edges.some(([a,b])=>a==='consolidation'&&b==='writing'));
assert(!dag.edges.some(([a,b])=>a==='consolidation'&&b==='outline'));
const config=JSON.parse(await readFile('opencode.json','utf8'));
assert(!config.model);
assert.equal(config.subagent_depth,1);
assert.equal(config.default_agent,manifest.primary_agent.id);
assert.equal(config.agent.build.disable,true);
assert.equal(config.agent.plan.disable,true);
assert.equal(config.permission.todowrite,'deny');
assert.equal(config.permission.todoread,'deny');
assert.equal(dag.host_entry.agent,manifest.primary_agent.id);
assert.equal(dag.host_entry.role,'direct_orchestrator');
assert.equal(dag.execution_policy.worker_dispatch,'layer_1_only');
console.log('Manifest, DAG, mobilework_search boundary, single-pass policy and model inheritance checks passed');
JS

# Version discipline: expert.json == Skills.md == CHANGELOG entry
node --input-type=module <<'JS'
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const expert=JSON.parse(await readFile('expert.json','utf8'));
const skills=await readFile('Skills.md','utf8');
const changelog=await readFile('CHANGELOG.md','utf8');
const version=String(expert.version);
assert.match(version,/^\d+\.\d+\.\d+$/);
const skillsVersion=(skills.match(/^version:\s*(\S+)\s*$/m)||[])[1];
assert.equal(skillsVersion,version,`Skills.md version ${skillsVersion} != expert.json ${version}`);
assert(new RegExp(`^## ${version.replace(/\./g,'\\.')}(?:（|\\s|$)`,'m').test(changelog),`CHANGELOG.md 缺少 ${version} 版本条目`);
assert.equal(expert.skills.length,1);
assert.equal(expert.skills[0].name,'report-render');
const skillDoc=await readFile('.opencode/skills/report-render/SKILL.md','utf8');
assert(skillDoc.includes('name: report-render'));
console.log('Version discipline checks passed');
JS

# Agent contract checks
primary=.opencode/agents/deepinsight-zyzx-light.md
rg -q '^mode: primary$' "$primary"
rg -q '^  todowrite: deny$' "$primary"
rg -q '^  todoread: deny$' "$primary"
rg -q 'mobilework_search: deny' "$primary"
rg -q 'node \.opencode/scripts/runtime\.mjs \*' "$primary"
rg -q 'MOBILEWORK_EXPERTS_DIR' "$primary"
rg -q '"zyzx-query-planner": allow' "$primary"
rg -q '50-final-report\.md' "$primary"
rg -q 'start-writing-batches' "$primary"
rg -q 'reconcile-requirements' "$primary"
rg -q '"zyzx-viz": allow' "$primary"
rg -q 'zyzx-viz' "$primary"
rg -q 'node \.opencode/skills/report-render/scripts/render-report\.mjs \*' "$primary"
rg -q 'node \.opencode/skills/report-render/scripts/export-report-pdf\.mjs \*' "$primary"
rg -q '30-report\.html' "$primary"

rg -q 'mobilework_search: allow' .opencode/agents/zyzx-web-researcher.md
rg -q 'websearch: deny' .opencode/agents/zyzx-web-researcher.md
rg -q 'webfetch: deny' .opencode/agents/zyzx-web-researcher.md
rg -q '搜索返回即最终口径' .opencode/agents/zyzx-web-researcher.md
rg -q '^  skill: allow$' .opencode/agents/zyzx-viz.md
rg -q 'mobilework_search: deny' .opencode/agents/zyzx-viz.md
rg -q 'websearch: deny' .opencode/agents/zyzx-viz.md
rg -q 'webfetch: deny' .opencode/agents/zyzx-viz.md
rg -q 'node \*render-report\.mjs \*' .opencode/agents/zyzx-viz.md
rg -q 'node \*export-report-pdf\.mjs \*' .opencode/agents/zyzx-viz.md
rg -q '50-final-report\.visual\.json' .opencode/agents/zyzx-viz.md
rg -q 'report-render' .opencode/agents/zyzx-viz.md
for agent in zyzx-query-planner zyzx-local-researcher zyzx-problem-consolidator zyzx-outline-architect zyzx-report-writer; do
  rg -q 'mobilework_search: deny' ".opencode/agents/${agent}.md"
  rg -q 'node \.opencode/scripts/runtime\.mjs context \*' ".opencode/agents/${agent}.md"
done
rg -q 'writer-batch-\*' .opencode/agents/zyzx-report-writer.md
rg -q 'needs_consolidation' .opencode/agents/zyzx-query-planner.md

# No agent or config may pin a model
if rg -n '^[[:space:]]*model:' .opencode/agents -g '*.md'; then
  echo '所有 Agent 必须继承当前 OpenCode 会话选择，不得写死模型' >&2
  exit 1
fi
if rg -n '"model"[[:space:]]*:' opencode.json; then
  echo 'opencode.json 不得覆盖当前会话模型' >&2
  exit 1
fi

# MobileWork ban on direct websearch/webfetch permissions
if rg -n 'websearch: allow|webfetch: allow' .opencode/agents; then
  echo 'MobileWork 包内禁止 websearch/webfetch 权限，公开检索必须走 mobilework_search' >&2
  exit 1
fi

# No retired build router or todo panels
test ! -e .opencode/prompts/build-router.md
if rg -n '开工即建待办|todo_write' .opencode/agents AGENTS.md; then
  echo '本包禁用通用待办列表，进度由真实Task与runtime状态展示' >&2
  exit 1
fi

# Avatars referenced by expert.json must exist
for avatar in deepinsight-zyzx-mw-light zyzx-query-planner zyzx-local-researcher zyzx-problem-consolidator zyzx-outline-architect zyzx-report-writer zyzx-web-researcher; do
  test -s "avatars/${avatar}.png"
done

# Flat global agent pool: di-* ids belong to the installed deepinsight-mw package and must not reappear here
if ls .opencode/agents/di-*.md >/dev/null 2>&1; then
  echo '宿主全局 agent 池为扁平命名空间，本包 worker 必须使用 zyzx-* 前缀，避免与 deepinsight-mw 的 di-* 冲突' >&2
  exit 1
fi

echo 'deepinsight zyzx mw-light agent, runtime, mobilework_search and final-Markdown checks passed'
