import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  isPendingSelectionBlocked,
  PENDING_ITEM_BLOCKED_CLASS,
} from "./pending-config-selectable";

describe("未生效 = 不可选择", () => {
  test("未生效且未选中 → 本次点击不改变选择", () => {
    expect(isPendingSelectionBlocked(true, false)).toBe(true);
  });

  test("已选中的未生效项仍可取消：否则用户被自己的旧选择困住", () => {
    expect(isPendingSelectionBlocked(true, true)).toBe(false);
  });

  test("已生效项不受影响", () => {
    expect(isPendingSelectionBlocked(false, false)).toBe(false);
    expect(isPendingSelectionBlocked(false, true)).toBe(false);
  });

  test("禁用态类名统一（禁用光标 + 降透明度）", () => {
    expect(PENDING_ITEM_BLOCKED_CLASS).toContain("cursor-not-allowed");
    expect(PENDING_ITEM_BLOCKED_CLASS).toContain("opacity-");
  });
});

/**
 * 入口守卫：所有「把配置项选进任务」的地方都必须消费同一条规则。
 * 新增选择入口时忘了接，用户就会选到引擎里还不存在的项（发送时才被门禁拦下）。
 */
describe("选择入口都接了同一条规则", () => {
  const surfaces: Array<[name: string, url: URL]> = [
    ["技能选择器（会话 + 新建任务草稿）", new URL("../session/surface/composer/skill-picker-dialog.tsx", import.meta.url)],
    ["首页技能胶囊", new URL("../session/surface/welcome-hero.tsx", import.meta.url)],
    ["专家目录卡片召唤", new URL("../experts/tabs-experts.tsx", import.meta.url)],
    ["输入框专家选择浮层", new URL("../session/surface/composer/composer.tsx", import.meta.url)],
    ["工具（MCP）选择器", new URL("../session/surface/composer/tool-picker.tsx", import.meta.url)],
    ["自动化：新建自动化里的技能/召唤专家下拉", new URL("../automation/create-automation-modal.tsx", import.meta.url)],
    ["我的专家：卡片「立即使用」", new URL("../experts/my-experts-page.tsx", import.meta.url)],
  ];

  for (const [name, url] of surfaces) {
    test(name, () => {
      const source = readFileSync(url, "utf8");
      expect(source).toContain("pending-config-selectable");
    });
  }
});

/**
 * 回归网：「立即生效」必须在 **pointerdown 捕获阶段**执行，且监听要挂在按钮**真正挂载**时。
 *
 * 两个坑都是实测踩出来的：
 * 1. 徽标常挂在 Popover 行上，tooltip 内容 portal 到 body —— 只挂 onClick 时，按下先被弹层当成
 *    「外部点击」卸载（Base UI useDismiss 在 document 捕获阶段监听 pointerdown），click 到不了按钮；
 * 2. tooltip 内容是**懒挂载**的：徽标 mount 那一刻按钮还不存在，用 `useEffect(..., [])` + `ref.current`
 *    会静默跳过，监听从来没挂上 —— 表现仍然是「点了立即生效没效果」。
 */
describe("徽标「立即生效」的点击路径", () => {
  test("捕获阶段 pointerdown + callback ref（不是 mount effect）", () => {
    const source = readFileSync(
      new URL("./pending-config-badge.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain('addEventListener("pointerdown", handler, true)');
    expect(source).toContain("stopPropagation()");
    // 必须是 callback ref：ref 上直接挂监听，按钮挂载即生效。
    expect(source).toContain("ref={attachPointerHandler}");
    expect(source).not.toContain("buttonRef.current");
  });

  test("技能市场卡片与技能详情页：未生效徽标 + 「试一试/去试试」置灰", () => {
    const source = readFileSync(
      new URL("../experts/tabs-skills.tsx", import.meta.url),
      "utf8",
    );
    // 市场卡片：pending 透传到卡片、试一试按 pending 置灰并给出原因。
    expect(source).toContain("pendingSkillIds={pendingSkillIds}");
    expect(source).toContain("tryEnabled={tryEnabled && !pending}");
    expect(source).toContain("tryDisabledReason");
    // 详情页：去试试同判据。
    expect(source).toContain("disabled={!enabled || pending}");
  });

  test("专家卡「已安装」与「未生效」并列渲染（不是二选一）", () => {
    const source = readFileSync(
      new URL("../experts/tabs-experts.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("installedEntry || pendingAgent");
    expect(source).toContain('t("experts.installed_badge")');
  });
});

/**
 * 判据唯一性守卫：技能/专家的「未生效」匹配必须走共享函数，不许各入口各写一套表达式
 * （历史上出现过「已安装卡片只查 id、市场卡片查 id||name」这类不一致）。
 */
describe("未生效判据只有一份实现", () => {
  const surfaces: Array<[name: string, url: URL, matcher: string]> = [
    ["技能选择器", new URL("../session/surface/composer/skill-picker-dialog.tsx", import.meta.url), "isPendingSkill"],
    ["技能库已安装卡片 / 市场卡片 / 详情页", new URL("../experts/tabs-skills.tsx", import.meta.url), "isPendingSkill"],
    ["首页技能胶囊", new URL("../session/surface/welcome-hero.tsx", import.meta.url), "isPendingSkill"],
    ["自动化：技能与召唤专家下拉", new URL("../automation/create-automation-modal.tsx", import.meta.url), "isPendingSkill"],
    ["输入框专家浮层", new URL("../session/surface/composer/composer.tsx", import.meta.url), "matchesPendingExpertInNames"],
  ];

  for (const [name, url, matcher] of surfaces) {
    test(name, () => {
      const source = readFileSync(url, "utf8");
      expect(source).toContain(matcher);
      // 不许再出现「自己拼 has(id) || has(name)」这类表达式。
      expect(source).not.toContain("pendingSkillIds.has(s.id) || pendingSkillIds.has(s.name)");
      expect(source).not.toContain("pendingSkillIds.has(skillDetail.skill.id)");
    });
  }
});
