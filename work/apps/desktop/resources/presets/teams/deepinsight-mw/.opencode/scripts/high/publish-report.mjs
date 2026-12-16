#!/usr/bin/env node
// 发布门禁与渲染兜底：dm-viz 薄壳（report-render 技能）产出 20-report.visual.json、
// 30-report.html 与 30-report.pdf 后，本脚本做确定性收口——
//   1. 门禁：execution trace 必须已有 visualization completed/failed 终态，拒绝静默跳过 dm-viz；
//   2. completed：校验 HTML 完整性，缺失时用技能脚本确定性补渲（恢复渲染）；
//   3. failed：删除失败尝试的半成品 visual JSON，走技能纯文本降级渲染；
//   4. PDF：缺失时用技能导出器确定性补导一次，失败只记录原因，不阻塞 Markdown/HTML 交付；
//   5. 写 31-render-state.json（模式与哈希），供 validate-run.mjs 验收。
// 用法：node publish-report.mjs <workspace_dir>

import { spawnSync } from 'node:child_process';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPostprocessedReferences, assertRenderedHtml, sha256File } from './publication-guards.mjs';

const workspace = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('用法：node publish-report.mjs <workspace_dir>');
const opencodeRoot = fileURLToPath(new URL('../..', import.meta.url));
const skillRenderScript = resolve(opencodeRoot, 'skills/report-render/scripts/render-report.mjs');
const skillPdfScript = resolve(opencodeRoot, 'skills/report-render/scripts/export-report-pdf.mjs');
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async (path) => stat(path).then((info) => info.isFile() && info.size > 0, () => false);
const runSkillScript = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const runError = (result) => `${(String(result.stderr || result.stdout || '').trim() || `退出码 ${result.status}`).split(/\r?\n/).at(-1)}`;

const reportPath = resolve(workspace, '20-report.md');
const visualPath = resolve(workspace, '20-report.visual.json');
const htmlPath = resolve(workspace, '30-report.html');
const pdfPath = resolve(workspace, '30-report.pdf');
if (!(await exists(reportPath))) throw new Error('缺少 20-report.md');
for (const script of [skillRenderScript, skillPdfScript]) {
  if (!(await exists(script))) throw new Error(`缺少 report-render 技能脚本：${script}`);
}

const trace = await readJson(resolve(workspace, '00-execution-trace.json')).catch(() => null);
const visualizationTerminal = trace?.events?.findLast((event) => event.node === 'visualization' && ['completed', 'failed'].includes(event.event));
if (!visualizationTerminal) {
  throw new Error('拒绝静默跳过 dm-viz：publish 前必须存在 visualization completed 或 failed 轨迹');
}
await assertPostprocessedReferences(workspace);

let mode;
if (visualizationTerminal.event === 'completed') {
  if (!(await exists(visualPath))) throw new Error('visualization 已登记完成但缺少 20-report.visual.json');
  if (await exists(htmlPath)) {
    mode = 'skill_render_completed';
  } else {
    // 恢复渲染：dm-viz 已产出 visual JSON，但 HTML 缺失（如子代理渲染步骤中断），用技能脚本确定性补渲。
    const render = runSkillScript(skillRenderScript, [reportPath, htmlPath]);
    if (render.status !== 0) throw new Error(`HTML 恢复渲染失败：${runError(render)}`);
    mode = 'skill_render_recovery';
  }
} else {
  // 降级：Task 失败后删除半成品 visual JSON，技能渲染脚本自动走纯文本模式（自动切章、保留表格与参考文献）。
  if (await exists(visualPath)) await unlink(visualPath).catch(() => {});
  const render = runSkillScript(skillRenderScript, [reportPath, htmlPath]);
  if (render.status !== 0) throw new Error(`确定性纯文本降级渲染失败：${runError(render)}`);
  mode = 'deterministic_text_fallback';
  if (visualizationTerminal.reason) process.stdout.write(`dm-viz 已真实尝试但失败（${visualizationTerminal.reason}），已降级为纯正文渲染\n`);
}
await assertRenderedHtml(htmlPath);

// PDF：缺失则确定性补导一次。导出失败（如环境无 Chrome/Edge）只记录原因，不阻塞交付。
let pdf = { generated: false, reason: '' };
if (await exists(pdfPath)) {
  pdf = { generated: true, reason: '' };
} else {
  const exportResult = runSkillScript(skillPdfScript, [htmlPath, pdfPath]);
  if (exportResult.status === 0 && (await exists(pdfPath))) {
    pdf = { generated: true, reason: '' };
  } else {
    pdf = { generated: false, reason: String(runError(exportResult)).slice(0, 300) };
    process.stdout.write(`PDF 导出失败（不阻塞 Markdown/HTML 交付）：${pdf.reason}\n`);
  }
}

const state = {
  schema_version: 1,
  generator: 'publish-report.mjs',
  mode,
  generated_at: new Date().toISOString(),
  visualization_task_status: visualizationTerminal.event,
  report_sha256: await sha256File(reportPath),
  references_sha256: await sha256File(resolve(workspace, '22-references.json')),
  visual_sha256: (await exists(visualPath)) ? await sha256File(visualPath) : null,
  html_sha256: await sha256File(htmlPath),
  pdf,
};
await writeFile(resolve(workspace, '31-render-state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
process.stdout.write(`发布完成（${mode}）：30-report.html${pdf.generated ? '、30-report.pdf' : '（PDF 未生成）'}\n`);
