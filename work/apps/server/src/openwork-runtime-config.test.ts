import { describe, expect, test } from "bun:test";
import { ENGINE_MEMORY_DEFAULTS } from "@openwork/mobilework-paths/config";
import {
  MOBILEWORK_AGENT_PROMPT,
  buildMobileworkAgentPrompt,
  MOBILEWORK_PLAN_PROMPT,
  buildOpenworkRuntimeConfigObject,
  resolveRuntimeDefaultAgent,
  withManagedBuiltinPlugins,
  withRuntimeToolPermissions,
} from "./openwork-runtime-config.js";

test("公众版忽略旧内置工具插件路径，保留用户插件并在其后应用引擎屏蔽策略", () => {
  const plugins = withManagedBuiltinPlugins([
    "/old/plugins/openwork-inner-browser.ts",
    "C:\\old\\plugins\\openwork-inner-browser.js",
    "file:///old/plugins/inner-browser-tools.js?v=1",
    "file:///old/plugins/mobilework-extensions-preview.js?v=1",
    "/old/plugins/openwork-browser-tools.ts",
    "user-plugin",
  ]);
  expect(plugins).not.toContain("/old/plugins/openwork-inner-browser.ts");
  expect(plugins).not.toContain("C:\\old\\plugins\\openwork-inner-browser.js");
  expect(plugins).not.toContain("file:///old/plugins/inner-browser-tools.js?v=1");
  expect(plugins).not.toContain("file:///old/plugins/mobilework-extensions-preview.js?v=1");
  expect(plugins).not.toContain("/old/plugins/openwork-browser-tools.ts");
  expect(plugins).toContain("user-plugin");
  expect(plugins.filter((plugin) => plugin.includes("mobilework-extensions-preview"))).toHaveLength(1);
  expect(plugins.filter((plugin) => plugin.includes("openwork-inner-browser"))).toHaveLength(0);
  expect(plugins.filter((plugin) => plugin.includes("inner-browser-tools"))).toHaveLength(1);
  expect(plugins.findIndex((plugin) => plugin.includes("mobilework-builtin-tool-policy"))).toBeGreaterThan(plugins.indexOf("user-plugin"));
  expect(withManagedBuiltinPlugins(plugins)).toEqual(plugins);
});

test("插件改名后的旧 openwork-* 受管路径按陈旧内置项剔除，用户目录同名插件保留", () => {
  const plugins = withManagedBuiltinPlugins([
    "/Applications/MobileWork.app/Contents/Resources/mobilecoder-plugins/openwork-otel.js",
    "C:\\Program Files\\MobileWork\\resources\\mobilecoder-plugins\\openwork-result-file.js",
    "/home/u/.mobilework/mobilecoder-plugins/openwork-compaction-pruner.js",
    "file:///opt/CMCC/MobileWork/resources/mobilecoder-plugins/openwork-system-prompt-merge.js?x=1",
    "/Applications/MobileWork_UAT.app/Contents/Resources/mobilecoder-plugins/mobilework-todo-language.js",
    "/Applications/MobileWork.app/Contents/Resources/opencode-plugins/openwork-otel.js",
    "/opt/CMCC/MobileWork/resources/opencode-plugins/mobilework-result-file.js",
    "/home/u/.config/mobile-coder/custom-openwork-otel.js",
    "user-plugin",
  ]);
  expect(plugins.some((plugin) => plugin.includes("/mobilecoder-plugins/openwork-"))).toBe(false);
  expect(plugins.some((plugin) => plugin.includes("/opencode-plugins/"))).toBe(false);
  expect(plugins.some((plugin) => plugin.includes("MobileWork_UAT.app"))).toBe(false);
  expect(plugins).toContain("/home/u/.config/mobile-coder/custom-openwork-otel.js");
  expect(plugins).toContain("user-plugin");
});

test("启动配置屏蔽引擎工具并保留原有权限", () => {
  expect(withRuntimeToolPermissions({ websearch: "allow", lsp: "allow", webfetch: "ask" })).toMatchObject({
    websearch: "deny", lsp: "deny", webfetch: "ask",
  });
});

/**
 * 执行角色统一到引擎内置 build（旧 mobilework 仅隐藏兼容别名）与计划模式提示词注入的
 * 唯一来源守护。
 */
describe("执行 / 计划角色配置", () => {
  test("执行角色使用内置 build：default_agent 与 MOBILEWORK_AGENT_PROMPT 参数齐备", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    expect(Reflect.get(runtime, "default_agent")).toBe("build");
    const agent = Reflect.get(runtime, "agent") as Record<string, Record<string, unknown>>;
    expect(agent.build?.prompt).toBe(MOBILEWORK_AGENT_PROMPT);
    expect(agent.build?.mode).toBe("primary");
    expect(agent.build?.temperature).toBe(0.2);
    expect(agent.build?.permission).toEqual({ question: "allow" });
    expect(agent.plan?.prompt).toBe(MOBILEWORK_PLAN_PROMPT);
  });

  test("mobilework 仅保留 hidden 兼容别名（同 prompt / 温度 / 权限），新会话不再使用", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    const agent = Reflect.get(runtime, "agent") as Record<string, Record<string, unknown>>;
    expect(agent.mobilework?.hidden).toBe(true);
    expect(agent.mobilework?.prompt).toBe(MOBILEWORK_AGENT_PROMPT);
    expect(agent.mobilework?.temperature).toBe(0.2);
    expect(agent.mobilework?.permission).toEqual({ question: "allow" });
  });

  test("只覆盖 plan 的 prompt：不写 mode / permission / tools，保留内置 plan 的只读权限", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    const agent = Reflect.get(runtime, "agent") as Record<string, Record<string, unknown>>;
    expect(agent.plan).not.toHaveProperty("mode");
    expect(agent.plan).not.toHaveProperty("permission");
    expect(agent.plan).not.toHaveProperty("tools");
  });

  test("历史 default_agent 归一：openwork / mobilework / 空 → build，其它值透传", () => {
    expect(resolveRuntimeDefaultAgent()).toBe("build");
    expect(resolveRuntimeDefaultAgent("openwork")).toBe("build");
    expect(resolveRuntimeDefaultAgent("mobilework")).toBe("build");
    expect(resolveRuntimeDefaultAgent("build")).toBe("build");
    expect(resolveRuntimeDefaultAgent("expert")).toBe("expert");
  });
});

/**
 * 引擎侧记忆子系统（session memory / memory extraction）的产品默认值：新工作区模板与
 * 托管引擎 inline 配置共用同一份常量。inline 层优先于工作区文件，存量工作区无需迁移
 * 配置即被关闭。
 */
describe("引擎侧记忆子系统关闭项", () => {
  test("inline 运行时配置携带关闭项，且与 mobilework-paths 默认值同源", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    expect(Reflect.get(runtime, "memory")).toEqual(ENGINE_MEMORY_DEFAULTS);
    expect(ENGINE_MEMORY_DEFAULTS).toEqual({ session_memory: false, auto_extract: false });
  });
});

/** 计划模式提示词的行为条款（引擎侧还有英文 plan system-reminder 兜底只读边界）。 */
describe("MOBILEWORK_PLAN_PROMPT 计划模式条款", () => {
  test("全程只读，计划文件是唯一可写文件，禁止用 bash/sed 等方式绕过", () => {
    expect(MOBILEWORK_PLAN_PROMPT).toContain("计划模式全程只读");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("计划文件是唯一允许写入的文件");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("不要绕过限制改用 bash、sed、echo 等方式写文件");
  });

  test("计划文件路径以系统提醒为准，不猜测、不写工作区", () => {
    expect(MOBILEWORK_PLAN_PROMPT).toContain("路径以本轮系统提醒给出的绝对路径为准");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("不要猜测路径");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("不要写到工作区里");
  });

  test("澄清走 question，收尾走 plan_exit，不以纯文本罗列问题", () => {
    expect(MOBILEWORK_PLAN_PROMPT).toContain("用 question 工具一次问清");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("调用 plan_exit 请求用户批准");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("不要用纯文本罗列问题等待回复");
  });

  test("计划内容包含目标、步骤、验证与风险", () => {
    expect(MOBILEWORK_PLAN_PROMPT).toContain("目标与验收标准");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("验证方式");
    expect(MOBILEWORK_PLAN_PROMPT).toContain("风险与回滚");
  });

  test("中文输出约束仍在，且不出现引擎品牌名", () => {
    expect(MOBILEWORK_PLAN_PROMPT).toContain("一律使用简体中文");
    expect(MOBILEWORK_PLAN_PROMPT).not.toMatch(/OpenCode|OpenWork|Cowork/);
  });
});

/**
 * 执行提示词的技能路径口径：提示词直接渲染当前进程解析出的真实路径（渠道与账号
 * 分根由 desktop 通过环境变量完成），不把内部环境变量名写给模型，也不罗列渠道后缀。
 */
describe("MOBILEWORK_AGENT_PROMPT 技能路径口径", () => {
  test("虚拟 HOME 与工具进程主目录不同时保留安装池绝对路径", () => {
    const home = "/Users/tester/cmcc/.mobilework_dev/electron-dev/mobilework-dev-data/home";
    const pool = `${home}/cmcc/.mobilework_dev/users/u1/skills`;
    const enabled = `${home}/cmcc/.mobilework_dev/users/u1/skills-enabled`;
    const config = `${home}/cmcc/.mobilework_dev/users/u1/skills-activated`;
    const prompt = buildMobileworkAgentPrompt({
      HOME: home,
      MOBILEWORK_SKILLS_DIR: pool,
      MOBILEWORK_SKILLS_ENABLED_DIR: enabled,
      MOBILE_CODER_CONFIG_DIR: config,
    });
    expect(prompt).toContain(`\`${pool}/<skill-id>/SKILL.md\``);
    expect(prompt).toContain(`\`${enabled}\``);
    expect(prompt).toContain(`\`${config}/skills\``);
    expect(prompt).not.toContain("`~/");
  });

  const desktopEnv = {
    HOME: "/home/tester",
    USERPROFILE: "/home/tester",
    MOBILEWORK_DIR_NAME: "cmcc/.mobilework",
    XDG_CONFIG_HOME: "/home/tester/cmcc/.mobilework/xdg/config",
  } satisfies NodeJS.ProcessEnv;

  test("直接渲染解析后的安装池/启用投影/发现目录，不暴露内部环境变量名", () => {
    const prompt = buildMobileworkAgentPrompt(desktopEnv);
    expect(prompt).toContain("`/home/tester/cmcc/.mobilework/skills/<skill-id>/SKILL.md`");
    expect(prompt).toContain("`/home/tester/cmcc/.mobilework/skills-enabled`");
    expect(prompt).toContain("`/home/tester/cmcc/.mobilework/skills-activated/skills`");
    expect(prompt).not.toMatch(/MOBILEWORK_SKILLS_DIR|MOBILEWORK_SKILLS_ENABLED_DIR|MOBILE_CODER_CONFIG_DIR/);
    expect(prompt).not.toContain(".mobile-coder/skills");
    expect(prompt).not.toContain("UAT/dev");
    expect(prompt).not.toContain("_uat");
  });

  test("路径跟随渠道与账号覆盖变化", () => {
    const uat = buildMobileworkAgentPrompt({ ...desktopEnv, MOBILEWORK_DIR_NAME: "cmcc/.mobilework_uat" });
    expect(uat).toContain("/home/tester/cmcc/.mobilework_uat/skills/<skill-id>/SKILL.md");

    // 账号分根后安装池/覆盖层由 desktop 注入账号目录，提示词跟随同一路径
    const account = buildMobileworkAgentPrompt({
      ...desktopEnv,
      MOBILEWORK_SKILLS_DIR: "/home/tester/cmcc/.mobilework/users/u1/skills",
      MOBILEWORK_SKILLS_ENABLED_DIR: "/home/tester/cmcc/.mobilework/users/u1/skills-enabled",
    });
    expect(account).toContain("/home/tester/cmcc/.mobilework/users/u1/skills/<skill-id>/SKILL.md");
    expect(account).toContain("`/home/tester/cmcc/.mobilework/users/u1/skills-enabled`");

    // 独立/工具场景没有渠道身份 → 路径包默认数据根
    const fallback = buildMobileworkAgentPrompt({});
    expect(fallback).toContain("/skills/<skill-id>/SKILL.md");
  });
});

/**
 * 守护「向用户提问」提示词条款（docs/fix-records 同源回归）：
 * question 弹窗链路依赖模型遵循这些条款调用 `question` 工具；
 * 删掉任一条款会让模型退回纯文本罗列问题/征求确认（2026-10-15 随机提问测试回归）。
 */
describe("MOBILEWORK_AGENT_PROMPT 向用户提问条款", () => {
  test("要求需要确认/选择时调用 question 工具，禁止纯文本征求确认", () => {
    expect(MOBILEWORK_AGENT_PROMPT).toContain("绝不要用纯文本征求确认");
    expect(MOBILEWORK_AGENT_PROMPT).toContain("调用 `question` 工具并给出明确选项");
  });

  test("用户显式要求提问时也必须用 question 工具，不得纯文本罗列后结束", () => {
    expect(MOBILEWORK_AGENT_PROMPT).toContain("向我提问");
    expect(MOBILEWORK_AGENT_PROMPT).toContain("不得把问题当作普通回复用纯文本罗列后直接结束");
  });

  test("开工前澄清需求/收集信息也必须走 question 工具", () => {
    expect(MOBILEWORK_AGENT_PROMPT).toContain("开工前需要向用户澄清关键信息");
    expect(MOBILEWORK_AGENT_PROMPT).toContain("不要在正文里罗列问题等待回复");
  });

  test("缺配置/凭据的针对性提问也路由到 question 工具", () => {
    expect(MOBILEWORK_AGENT_PROMPT).toContain("缺少必需的配置或凭据时，用 `question` 工具问一个针对性的问题");
  });

  test("先正文后 question 的收尾顺序引导仍在", () => {
    expect(MOBILEWORK_AGENT_PROMPT).toContain("再调用 `question` 收集决定");
  });
});
