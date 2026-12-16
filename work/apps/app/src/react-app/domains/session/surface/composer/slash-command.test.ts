import { describe, expect, test } from "bun:test";

import {
  buildSlashMenuItems,
  compactSlashCommand,
  parseSlashCommandInvocation,
  getSlashCommandQuery,
  isCompactCommand,
  isSlashMenuItemBlocked,
  slashMenuSelectionDraft,
  groupSlashMenuItems,
  searchSlashMenuItems,
  isCompactCommandSelected,
} from "./slash-command";

describe("buildSlashMenuItems", () => {
  test("只规范化 source，不注入原生命令", () => {
    expect(buildSlashMenuItems([
      { id: "skill:writing", name: "writing", displayName: "写作" },
    ])).toEqual([
      { id: "skill:writing", name: "writing", displayName: "写作", source: "skill" },
    ]);
  });

  test("与原生命令同名的技能仍出现在列表中", () => {
    expect(buildSlashMenuItems([
      { id: "skill:tender", name: "tender-archive-acceptance", displayName: "招投标档案归档验收" },
    ])).toEqual([
      { id: "skill:tender", name: "tender-archive-acceptance", displayName: "招投标档案归档验收", source: "skill" },
    ]);
  });
});

describe("压缩指令的场景和分组", () => {
  const skills = [
    { id: "skill:writing", name: "writing" },
    { id: "skill:mobilework-knowledge", name: "mobilework-knowledge" },
  ];

  test("新建任务只有技能分组，不展示指令标题", () => {
    const groups = groupSlashMenuItems(buildSlashMenuItems(skills));
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((item) => item.id)).toEqual(skills.map((item) => item.id));
    expect(groups[0].label).toBe("技能（2）");
  });

  test("任务对话的技能在前、压缩指令独立在后，不改动技能面板列表", () => {
    const items = buildSlashMenuItems(skills, true);
    expect(items.map((item) => item.id)).toEqual(["skill:writing", "skill:mobilework-knowledge", "cmd:compact"]);
    expect(skills).toHaveLength(2);
    expect(groupSlashMenuItems(items).map((group) => group.label)).toEqual(["技能（2）", "指令（1）"]);
  });

  test("搜索命中顺序不能让指令穿插到技能中；导航索引与显示顺序一致", () => {
    const items = buildSlashMenuItems(skills, true);
    const groups = groupSlashMenuItems([items[2], items[1], items[0]]);
    expect(groups.flatMap((group) => group.items.map((item, i) => [group.startIndex + i, item.id])))
      .toEqual([[0, "skill:mobilework-knowledge"], [1, "skill:writing"], [2, "cmd:compact"]]);
    expect(groupSlashMenuItems([items[2]])[0]).toMatchObject({ label: "指令（1）", startIndex: 0 });
    expect(groupSlashMenuItems([])).toEqual([]);
  });

  test("候选中已有压缩或其他原生命令时按场景重新筛选，不重复或意外开放", () => {
    const items = [...skills, compactSlashCommand(), { id: "cmd:other", name: "other", source: "command" as const }];
    expect(buildSlashMenuItems(items, true).map((item) => item.id)).toEqual(["skill:writing", "skill:mobilework-knowledge", "cmd:compact"]);
    expect(buildSlashMenuItems(items, false).map((item) => item.id)).toEqual(skills.map((item) => item.id));
  });

  test("技能较多时指令保持独立分组，筛选后跨组导航索引仍连续", () => {
    const manySkills = Array.from({ length: 40 }, (_, index) => ({ id: `skill:${index}`, name: `技能${index}` }));
    const items = buildSlashMenuItems(manySkills, true);
    const result = searchSlashMenuItems(items, "");
    expect(result.groups.map((group) => [group.source, group.items.length, group.startIndex]))
      .toEqual([["skill", 40, 0], ["command", 1, 40]]);
    expect(result.items[40].id).toBe("cmd:compact");
    const commandsOnly = searchSlashMenuItems(items, "压缩");
    expect(commandsOnly.groups.map((group) => group.source)).toEqual(["command"]);
    expect(commandsOnly.groups[0].startIndex).toBe(0);
    expect(commandsOnly.defaultIndex).toBe(0);
    expect(searchSlashMenuItems(items, "技能39").groups.map((group) => group.source)).toEqual(["skill"]);
  });
});

describe("slashMenuSelectionDraft", () => {
  test("命令与技能生成各自的编辑器语法", () => {
    expect(slashMenuSelectionDraft({ id: "cmd:review", name: "review", source: "command" }))
      .toBe("/review ");
    expect(slashMenuSelectionDraft({ id: "skill:writing", name: "writing", source: "skill" }))
      .toBe("[skill writing] ");
    expect(slashMenuSelectionDraft(compactSlashCommand())).toBe("/压缩 ");
  });
});

describe("isSlashMenuItemBlocked（未生效技能不可选）", () => {
  test("未生效的技能被禁用；命令与已生效技能不受影响", () => {
    const pending = new Set(["excel-splitter"]);
    expect(isSlashMenuItemBlocked({ name: "excel-splitter", source: "skill" }, pending)).toBe(true);
    expect(isSlashMenuItemBlocked({ name: "writing", source: "skill" }, pending)).toBe(false);
    // 同名命令优先且不受技能状态影响（技能禁用不该连带禁掉命令）。
    expect(isSlashMenuItemBlocked({ name: "excel-splitter", source: "command" }, pending)).toBe(false);
  });

  test("没有未生效集合时都不禁用", () => {
    expect(isSlashMenuItemBlocked({ name: "excel-splitter", source: "skill" })).toBe(false);
    expect(isSlashMenuItemBlocked({ name: "excel-splitter", source: "skill" }, new Set())).toBe(false);
  });
});

test("压缩指令与同名技能保持独立", () => {
  const items = buildSlashMenuItems([
    { id: "skill:compact", name: "compact", source: "skill" },
    { id: "skill:mobilework-knowledge", name: "mobilework-knowledge", source: "skill" },
  ], true);
  expect(items.map((item) => item.id)).toEqual(["skill:compact", "skill:mobilework-knowledge", "cmd:compact"]);
  expect(items[0]).toMatchObject({ name: "compact", source: "skill" });
  expect(items[2]).toMatchObject({ id: "cmd:compact", name: "压缩", source: "command" });
  expect(slashMenuSelectionDraft(items[2])).toBe("/压缩 ");
  expect(slashMenuSelectionDraft(items[0])).toBe("[skill compact] ");
  expect(parseSlashCommandInvocation("/压缩")).toEqual({ name: "压缩", arguments: "" });
  expect(parseSlashCommandInvocation("/compact")).toEqual({ name: "compact", arguments: "" });
  expect(getSlashCommandQuery("/压")).toBe("压");
  expect(isCompactCommand("compact-files")).toBe(false);
});

test("只在压缩完成选择后锁定，搜索、技能和无效参数草稿仍可编辑", () => {
  expect(isCompactCommandSelected(slashMenuSelectionDraft(compactSlashCommand()))).toBe(true);
  expect(isCompactCommandSelected("/compact ")).toBe(true);
  for (const draft of ["/", "/压", "/压缩", "[skill compact] ", "/compact-files ", "/压缩 附加内容 ", " /压缩 ", ""]) {
    expect(isCompactCommandSelected(draft)).toBe(false);
  }
});

describe("搜索后回车默认选择", () => {
  const expert = {
    id: "skill:mobilework-expert-manager", name: "mobilework-expert-manager",
    displayName: "MobileWork 专家管理器",
    description: "外部压缩包、附件和陌生目录默认只做安全检查。",
  };
  const items = buildSlashMenuItems([expert], true);

  test("名称精确命中的压缩优先，技能描述命中仍展示但不抢回车", () => {
    const menu = searchSlashMenuItems(items, "压缩");
    expect(menu.groups.map((group) => group.label)).toEqual(["技能（1）", "指令（1）"]);
    expect(menu.items.map((item) => item.id)).toEqual([expert.id, "cmd:compact"]);
    expect(menu.defaultIndex).toBe(1);
    expect(slashMenuSelectionDraft(menu.items[menu.defaultIndex])).toBe("/压缩 ");
  });

  test("部分名称按相关性默认选中，不被技能在前的分组顺序覆盖", () => {
    const menu = searchSlashMenuItems(items, "压");
    expect(menu.items[menu.defaultIndex].id).toBe("cmd:compact");
  });

  test("英文别名精确命中指令；同名技能仍可手动选择", () => {
    const menu = searchSlashMenuItems(buildSlashMenuItems([
      expert, { id: "skill:compact", name: "compact" },
    ], true), "compact");
    expect(menu.items.map((item) => item.id)).toContain("skill:compact");
    expect(menu.items[menu.defaultIndex].id).toBe("cmd:compact");
  });

  test("技能完整展示名命中可正常回车选择；空查询保持原有首项", () => {
    const menu = searchSlashMenuItems(items, expert.displayName);
    expect(slashMenuSelectionDraft(menu.items[menu.defaultIndex])).toBe("[skill mobilework-expert-manager] ");
    expect(searchSlashMenuItems(items, "").defaultIndex).toBe(0);
  });

  test("新任务不因输入英文别名注入指令；无结果仍返回有效的空菜单", () => {
    expect(searchSlashMenuItems(buildSlashMenuItems([expert]), "compact").items).toEqual([]);
    expect(searchSlashMenuItems(items, "没有这个名称").items).toEqual([]);
    expect(searchSlashMenuItems([], "压缩").defaultIndex).toBe(0);
  });
});
