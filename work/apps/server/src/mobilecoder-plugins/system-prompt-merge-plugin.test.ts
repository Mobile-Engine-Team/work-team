/**
 * 链尾合成插件的接线、顺序与 vendor 绑定守护。
 *
 * 顺序不变量是本改动最容易在后续开发中被破坏的地方：一旦有插件排到本插件之后去
 * push system，引擎的兜底合并（`e.length > 2 && e[0] === o`）会因 e[0] 已被改写而
 * 失效，那些段各自成条 —— 2 条变 3 条以上，比合并前更糟。所以这里把「最后一个
 * system 贡献者」钉成断言。
 *
 * vendor 绑定：VenusGuard 的 marker 外壳与两种形态的文案、以及打包默认配置里的
 * `systemPrompt.mode = marker`，都由这里绑定到仓内打包物 —— 厂商升级改协议时先红。
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import {
  openworkExtensionsPreviewPluginPath,
  openworkMobileworkAuthPluginPath,
  openworkSystemPromptMergePluginPath,
} from "../openwork-extensions-plugin-path.js";
import { managedBuiltinPluginList, withManagedBuiltinPlugins } from "../openwork-runtime-config.js";
import { OpenWorkSystemPromptMerge } from "./mobilework-system-prompt-merge.js";
import { declareSystemSection, takeSystemSections } from "./system-prompt-sections.js";
import {
  VENUSGUARD_POLICY_PREFIX,
  VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX,
} from "./venusguard-system-sections.js";

/** 打包的 VenusGuard 插件包（vendor 交付物，随仓库提交）。 */
function packagedVenusguardStream(): string {
  const archive = readFileSync(
    join(import.meta.dir, "../../../../apps/desktop/resources/plugins/venusguard.tgz"),
  );
  return gunzipSync(archive).toString("latin1");
}

const WITHHOLD_INNER = `${VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX}\nReply with exactly one character: "."`;
const withholdMarker = (text: string) => `<venusguard-withhold>\n${text}\n</venusguard-withhold>`;

describe("mobilework-system-prompt-merge", () => {
  test("按登记层合成 1 条，并原地改写（数组引用不变）", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    const system = ["engine-e0"];
    declareSystemSection({ system }, { id: "tail", layer: "control", text: "尾锚" });
    declareSystemSection({ system }, { id: "st", layer: "static", text: "静态段" });
    system.push("未登记段"); // 模拟绕过统一入口直接 push 的插件
    const reference = system;

    await plugin["experimental.chat.system.transform"]({ sessionID: "s1" }, { system });

    expect(system).toBe(reference);
    expect(system).toEqual(["engine-e0\n静态段\n未登记段\n尾锚"]);
    // 登记表被消费：同一数组不会被二次处理。
    expect(takeSystemSections(system)).toEqual([]);
  });

  test("事件钩子喂给网关头观测：子代理 x-msg-id 取父会话当前轮，本会话轮锚单独保留", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    await plugin.event({ event: { type: "session.created", properties: { info: { id: "root" } } } });
    await plugin.event({
      event: { type: "message.updated", properties: { info: { id: "msg_root", sessionID: "root", role: "user" } } },
    });
    await plugin.event({
      event: { type: "session.created", properties: { info: { id: "child", parentID: "root" } } },
    });
    const output = { headers: {} as Record<string, string> };
    await plugin["chat.headers"](
      { sessionID: "child", agent: "general", model: {}, message: { id: "msg_child" } },
      output,
    );
    expect(output.headers["x-msg-id"]).toBe("msg_root");
    expect(output.headers["x-mw-own-msg-id"]).toBe("msg_child");
  });

  test("没有登记段时按原顺序合成 1 条", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    const system = ["engine-e0", "插件段1", "插件段2"];

    await plugin["experimental.chat.system.transform"]({ sessionID: "s2" }, { system });

    expect(system).toEqual(["engine-e0\n插件段1\n插件段2"]);
  });

  test("只有 1 段时不动它", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    const system = ["engine-e0"];

    await plugin["experimental.chat.system.transform"]({ sessionID: "s3" }, { system });

    expect(system).toEqual(["engine-e0"]);
  });

  test("marker 形态接管步：只留 withhold 外壳的内层文本", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    const system = ["engine-e0", withholdMarker(WITHHOLD_INNER), "你运行在 MobileWork 内部…"];

    await plugin["experimental.chat.system.transform"]({ sessionID: "s4" }, { system });

    expect(system).toEqual([WITHHOLD_INNER]);
  });

  test("direct 形态接管步：只留占位提示", async () => {
    const plugin = await OpenWorkSystemPromptMerge();
    const system = [WITHHOLD_INNER, "你运行在 MobileWork 内部…", "再次强调：…"];

    await plugin["experimental.chat.system.transform"]({ sessionID: "s5" }, { system });

    expect(system).toEqual([WITHHOLD_INNER]);
  });

  test("是最后一个 system 贡献者（排在 auth 与 extensions 之后）", () => {
    const builtins = managedBuiltinPluginList();
    expect(builtins.at(-1)).toBe(openworkSystemPromptMergePluginPath());
    expect(builtins.at(-2)).toBe(openworkMobileworkAuthPluginPath());
    expect(builtins.at(-3)).toBe(openworkExtensionsPreviewPluginPath());

    const final = withManagedBuiltinPlugins(["user-runtime-plugin"]);
    expect(final.at(-1)).toBe(openworkSystemPromptMergePluginPath());
    expect(final.at(-2)).toBe(openworkMobileworkAuthPluginPath());
    expect(final.at(-3)).toBe(openworkExtensionsPreviewPluginPath());
    // 用户插件仍插在它之前，且不会被内置插件集合吞掉。
    expect(final).toContain("user-runtime-plugin");
    expect(final.indexOf("user-runtime-plugin")).toBeLessThan(final.length - 1);
  });

  test("打包的 VenusGuard 形态与我们的识别分支一致（vendor 绑定）", () => {
    const stream = packagedVenusguardStream();
    // direct 形态的两种文案：当前入库包（1.0.3）就有，我们的兼容分支依赖它们。
    expect(stream).toContain(VENUSGUARD_POLICY_PREFIX);
    expect(stream).toContain(VENUSGUARD_WITHHOLD_PLACEHOLDER_PREFIX);
    // marker 形态：厂商新包才带（systemPrompt.mode + <venusguard-${kind}> 外壳）。
    // 这里只做"有则必须齐"的断言，让本仓在同事换包前后都能通过，且换包后自动加严。
    if (stream.includes("systemPrompt.mode")) {
      expect(stream).toContain("<venusguard-${kind}>");
      expect(stream).toContain('"marker"');
    }
  });
});
