import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPLACEMENTS = [
  ['（15 秒无响应将保持 plan 模式）', ''],
  [' (stays in plan mode if no response within 15s)', ''],
  ['// YOLO：无需用户交互，plan→build 默认同意；否则须用户在 15s 内显式同意', '// YOLO：无需用户交互；否则一直等待用户明确选择或中止任务'],
  [': await confirmSwitch({ ctx, lang, ...texts, timeoutMs: PLAN_SWITCH_CONFIRM_TIMEOUT_MS })', ': await confirmSwitch({ ctx, lang, ...texts })'],
  ['User skipped leaving plan mode (chose Skip / timed out / session aborted). ', 'User skipped leaving plan mode (chose Skip / session aborted). '],
  ['（enter/exit 均传 15s）', '（仅 enter 传 15s；exit 等待用户选择）'],
  ['/** enter/exit 均传 PLAN_SWITCH_CONFIRM_TIMEOUT_MS */', '/** 仅 enter 传 PLAN_SWITCH_CONFIRM_TIMEOUT_MS */'],
  ['* plan_enter / plan_exit 模式切换确认弹窗超时时间。', '* plan_enter 模式切换确认弹窗超时时间；plan_exit 不设超时。'],
];

/**
 * mc-sdk-1109-v1 的 plan.ts 仍与 1101 相同，plan_exit 会在 15 秒后代用户跳过。本地适配只取消退出计划的超时，
 * 原包不变，开发启动和发布编译共用；供方支持无超时确认后由 SDK 升级任务移除此补丁。
 */
export function applyPlanExitConfirmationPatch(runtimeDir) {
  const engine = join(runtimeDir, 'node_modules', '@mobile-coder', 'engine');
  const file = join(engine, 'src', 'tool', 'plan.ts');
  if (!existsSync(file)) {
    if (!existsSync(join(engine, 'package.json'))) return 'skipped';
    throw new Error('已安装的引擎缺少 tool/plan.ts，无法取消计划执行确认超时');
  }
  const original = readFileSync(file, 'utf8');
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  let source = original.replaceAll('\r\n', '\n');
  if (REPLACEMENTS.every(([from, to]) => !source.includes(from) && (!to || source.includes(to)))) return 'already';
  for (const [from, to] of REPLACEMENTS) {
    if (source.split(from).length !== 2) throw new Error('计划执行确认补丁无法套用，供方 plan.ts 与 mc-sdk-1109-v1 不一致');
    source = source.replace(from, to);
  }
  // 发布安装使用硬链接；替换目录项，避免改写 pnpm 缓存或其他工作副本的引擎。
  writeFileSync(`${file}.mobilework-tmp`, newline === '\n' ? source : source.replaceAll('\n', '\r\n'));
  renameSync(`${file}.mobilework-tmp`, file);
  return 'patched';
}
