/**
 * 引擎内插件会话存储的根解析守护。
 *
 * `context-prompts` / `tool-results-v1` 都是按会话写盘的个人数据（技能提醒锚点、
 * 工具结果索引）：根必须由 `@openwork/mobilework-paths` 的
 * `mobileworkContextPromptsDir()` / `mobileworkToolResultsDir()` 解析——账号态落到
 * `<账号根>/...`，standalone server（无桌面主进程注入 env）回落共享根。
 *
 * 回归背景：插件曾自行拼 `mobileworkRoot()/context-prompts`。账号隔离把引擎的沙箱
 * 申报范围收窄到账号根之后，这条共享根路径成了「workDir 外未知路径」，**每个新会话
 * 的第一条消息**都会弹一次沙箱操作审批（客户现场：发「你好」即弹，路径就是
 * `<共享根>/context-prompts/<digest>/lock`），同时共享根还会让两个账号互相看见对方的
 * 会话存储。行为守则：HITL-55（应用自身的数据根按实际位置自动登记）。
 *
 * 本测试是静态扫描（与 plugin-entry-exports.test.ts 同款）：新增这类会话存储时补进
 * STORES 清单，否则守护不覆盖。
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const STORES = [
  { file: "context-prompt-runtime-core.ts", resolver: "mobileworkContextPromptsDir(" },
  { file: "tool-result-runtime-core.ts", resolver: "mobileworkToolResultsDir(" },
];

test("插件会话存储的根只来自 mobilework-paths 的账号级解析", () => {
  for (const { file, resolver } of STORES) {
    const source = readFileSync(join(import.meta.dir, file), "utf8");
    expect(source).toContain(resolver);
    expect(source).not.toContain("mobileworkRoot(");
  }
});
