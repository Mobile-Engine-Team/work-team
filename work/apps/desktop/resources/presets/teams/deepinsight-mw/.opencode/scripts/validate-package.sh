#!/usr/bin/env bash
# validate-package.sh — deepinsight-mw（三档量级合并包）结构自检。
# 只证明配置与文件布局自洽；静态验证 != 真实研究交付（见 AGENTS.md 开发与验收）。
set -euo pipefail
cd "$(dirname "$0")/../.."

fail() { echo "FAIL: $1" >&2; exit 1; }

# 1. 根清单
for f in AGENTS.md Skills.md expert.json opencode.json .opencode/agents/deepinsight-dispatcher.md; do
  [ -s "$f" ] || fail "缺少根清单文件：$f"
done
command -v node >/dev/null || fail "需要 node"
node -e "JSON.parse(require('fs').readFileSync('expert.json','utf8'))" || fail "expert.json 不可解析"
node -e "JSON.parse(require('fs').readFileSync('opencode.json','utf8'))" || fail "opencode.json 不可解析"

# 2. expert.json 与 agent 文件一一对应
node -e '
const fs = require("fs");
const manifest = JSON.parse(fs.readFileSync("expert.json", "utf8"));
const primary = manifest.primary_agent.id + ".md";
if (!fs.existsSync(".opencode/agents/" + primary)) { console.error("primary 缺文件: " + primary); process.exit(1); }
for (const sub of manifest.subagents) {
  const p = ".opencode/agents/" + sub.id + ".md";
  if (!fs.existsSync(p)) { console.error("subagent 缺文件: " + p); process.exit(1); }
  const body = fs.readFileSync(p, "utf8");
  if (!/^mode:\s*subagent/m.test(body)) { console.error(sub.id + " 不是 subagent 模式"); process.exit(1); }
}
const ids = new Set(manifest.subagents.map((s) => s.id));
if (ids.size !== manifest.subagents.length) { console.error("subagent id 重复"); process.exit(1); }
for (const tier of ["dl-", "dm-", "dh-"]) {
  const count = [...ids].filter((id) => id.startsWith(tier)).length;
  if (count < 7) { console.error(tier + "* worker 不足：" + count); process.exit(1); }
}
console.log("expert.json manifest OK: 1 primary + " + manifest.subagents.length + " subagents");
' || fail "expert.json 与 agents 目录不一致"

# 3. DAG 契约
for tier in light medium high; do
  f=".opencode/pipeline/$tier/deepinsight-dag.json"
  [ -s "$f" ] || fail "缺少 DAG 契约：$f"
  node -e "
const j = JSON.parse(require('fs').readFileSync('$f', 'utf8'));
const tiers = { light: 'dl-', medium: 'dm-', high: 'dh-' };
for (const n of j.nodes) {
  if (!n.agent.startsWith(tiers['$tier'])) { console.error('$tier DAG 节点 ' + n.node + ' 绑定了外档 agent: ' + n.agent); process.exit(1); }
  if (!fs.existsSync('.opencode/agents/' + n.agent + '.md')) { console.error('$tier DAG 节点 ' + n.node + ' 的 agent 缺文件: ' + n.agent); process.exit(1); }
}
console.log('$tier DAG OK: ' + j.nodes.length + ' nodes');
" || fail "$tier DAG 校验失败"
done

# 4. 脚本域：语法 + 档位引用不串域
for tier in light medium high; do
  for s in .opencode/scripts/$tier/*.mjs; do
    [ -e "$s" ] || fail "脚本域为空：$tier"
    node --check "$s" || fail "语法错误：$s"
  done
done
node --check .opencode/scripts/shared/citation-style.mjs || fail "语法错误：shared/citation-style.mjs"
node --check .opencode/skills/report-render/scripts/render-report.mjs || fail "语法错误：render-report.mjs"
node --check .opencode/skills/report-render/scripts/export-report-pdf.mjs || fail "语法错误：export-report-pdf.mjs"

if grep -rq --include='*.mjs' "\.opencode/scripts/\(pipeline-state\|validate-run\|postprocess-report\|report-batches\|publish-report\|pipeline-commit\|assemble-parts\)" .opencode/scripts; then
  fail "存在未分域的脚本路径引用（应指向 scripts/light|medium|high/）"
fi

# 5. 引用样式契约三档接线
grep -q "shared/citation-style" .opencode/scripts/light/pipeline-state.mjs || fail "light 未接 citation-style"
grep -q "shared/citation-style" .opencode/scripts/medium/postprocess-report.mjs || fail "medium postprocess 未接 citation-style"
grep -q "shared/citation-style" .opencode/scripts/medium/validate-run.mjs || fail "medium validate-run 未接 citation-style"
grep -q "shared/citation-style" .opencode/scripts/high/postprocess-report.mjs || fail "high postprocess 未接 citation-style"
grep -q "shared/citation-style" .opencode/scripts/high/validate-run.mjs || fail "high validate-run 未接 citation-style"

# 6. 共享渲染引擎与离线 lib
[ -s .opencode/lib/echarts.min.js ] || fail "缺少包内 lib/echarts.min.js"
[ -s .opencode/lib/marked.min.js ] || fail "缺少包内 lib/marked.min.js"
[ -s .opencode/skills/report-render/SKILL.md ] || fail "缺少 report-render SKILL.md"
grep -q "registry.npmmirror.com" .opencode/skills/report-render/templates/report.html.tpl || fail "模板缺少 npmmirror 锁版兜底标签"
grep -q "库本地化" .opencode/skills/report-render/scripts/render-report.mjs || fail "渲染脚本缺少库内联逻辑"

# 7. 搜索通道：三档统一宿主 mobilework_search，无本地 MCP
if [ -d .opencode/mcp ] && [ -n "$(ls -A .opencode/mcp 2>/dev/null)" ]; then
  fail "不应存在本地 MCP 目录（三档统一宿主 mobilework_search）"
fi
if grep -q '"oc_search"\|"mw_search_batch"' opencode.json; then
  fail "opencode.json 不得注册已退役的本地搜索 MCP"
fi

# 8. 档位 workspace 前缀与渲染产物契约
grep -q "research-workspace/light-" .opencode/agents/deepinsight-light.md || fail "light 缺 workspace 档位前缀"
grep -q "research-workspace/medium-" .opencode/agents/deepinsight-medium.md || fail "medium 缺 workspace 档位前缀"
grep -q "research-workspace/high-" .opencode/agents/deepinsight-high.md || fail "high 缺 workspace 档位前缀"
grep -q "20-report.visual.json" .opencode/agents/deepinsight-high.md || fail "high 未接入 report-render 产物契约"
grep -q "publish-report" .opencode/agents/deepinsight-high.md || fail "high 未接入 publish-report 兜底"

# 8.1 搜索通道契约：三档统一宿主 mobilework_search，本地搜索 MCP 已全部退役
grep -q "mobilework_search: allow" .opencode/agents/dh-web-researcher.md || fail "dh-web-researcher 未接宿主 mobilework_search"
grep -q "mobilework_search: allow" .opencode/agents/dm-web-researcher.md || fail "dm-web-researcher 未接宿主 mobilework_search"
grep -q "mobilework_search: allow" .opencode/agents/dl-web-researcher.md || fail "dl-web-researcher 未接宿主 mobilework_search"
if grep -rq --exclude=validate-package.sh "mw_search_batch\|oc_search\|360_aiso" .opencode/agents .opencode/scripts .opencode/pipeline .opencode/skills AGENTS.md Skills.md expert.json opencode.json; then
  fail "仍残留已退役搜索通道引用（mw_search_batch / oc_search / 360_aiso）"
fi

# 9. 已删除的旧渲染节点不得残留
if grep -rq "dh-html-renderer\|dh-pdf-exporter" .opencode/agents .opencode/pipeline/high; then
  fail "仍残留已删除的 dh-html-renderer / dh-pdf-exporter 引用"
fi
if grep -rq "25-visual-report\|35-report\.pdf\|36-pdf-export-state" .opencode/agents .opencode/scripts/high .opencode/pipeline/high; then
  fail "仍残留旧渲染产物名（25-visual-report / 35-report.pdf / 36-pdf-export-state）"
fi

# 10. 版本一致性：expert.json / Skills.md / CHANGELOG.md 三处同步
VER=$(node -e "console.log(JSON.parse(require('fs').readFileSync('expert.json','utf8')).version)" 2>/dev/null)
SV=$(sed -n 's/^version:[[:space:]]*//p' Skills.md | head -n1)
[ -n "$VER" ] || fail "expert.json 缺少 version"
[ "$VER" = "$SV" ] || fail "Skills.md version($SV) 与 expert.json($VER) 不一致"
[ -s CHANGELOG.md ] || fail "缺少 CHANGELOG.md（修复/变更时必须登记条目并升版本号）"
grep -q "^## $VER" CHANGELOG.md || fail "CHANGELOG.md 缺少当前版本 $VER 的条目"

echo "deepinsight-mw v$VER 包结构自检通过：dispatcher + 三档编排专家 + 24 worker + 共享渲染/引用契约。"
