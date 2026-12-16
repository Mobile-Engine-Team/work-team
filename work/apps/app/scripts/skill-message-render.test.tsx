import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SkillTool } from "../src/components/tools/skill";
import type { SkillToolPart } from "../src/lib/build-in-tools";
import {
  buildSessionSkillDisplayState,
  buildSkillDisplayMetadataMap,
  buildUserSkillPromptDisplayParts,
  skillToolSummaryTitle,
} from "../src/react-app/domains/shared/skill-display-names";

const machineId = "content-creator-cn";
const displayName = "中文内容创作者";
const displayNames = { [machineId]: displayName };

// SkillToolPart = DynamicToolUIPart & { toolName } & (按 state 分支的联合)，是个
// 判别联合的交叉类型。**不能**先攒一个 base 再 `{ ...base, state, output }` 展开：
// 展开会丢掉返回类型提供的上下文类型（contextual typing），TS 便无法把结果对准
// 联合里的某个成员，报「不可赋给 A & B & C」。每个分支直接返回完整字面量即可。
function skillPart(state: SkillToolPart["state"]): SkillToolPart {
  const toolCallId = `skill-${state}`;
  const input = { name: machineId };
  if (state === "output-available") {
    return { type: "dynamic-tool", toolName: "skill", toolCallId, input, state, output: "Skill loaded" };
  }
  if (state === "output-error") {
    return { type: "dynamic-tool", toolName: "skill", toolCallId, input, state, errorText: "Failed" };
  }
  // 这一支的 state 仍是 5 个成员的联合（input-streaming / input-available /
  // approval-requested / approval-responded / output-denied），它们在
  // SkillToolPart 里共用同一个变体 `{ state: Exclude<...>; input }`，运行时形状
  // 完全一致。但 TS 不对联合做分配律展开，无法把「state 是联合」的对象对准某个
  // 成员——类型系统表达不了这层等价，故此处断言必要。
  return { type: "dynamic-tool", toolName: "skill", toolCallId, input, state } as SkillToolPart;
}

describe("production skill presentation model", () => {
  test("models the sent capsule and completed tool summary", () => {
    const prompt = `Load [skill ${machineId}] and follow its instructions. 写一篇春天的作文`;
    expect(buildUserSkillPromptDisplayParts(prompt, displayNames)).toEqual([
      {
        type: "skill",
        machineName: machineId,
        displayName,
        source: `Load [skill ${machineId}] and follow its instructions.`,
      },
      { type: "text", text: " 写一篇春天的作文" },
    ]);
    expect(skillToolSummaryTitle(machineId, displayNames)).toBe(`加载技能 ${displayName}`);
  });

  test("rebuilds display names for a reopened historical transcript", () => {
    const reopened = buildSessionSkillDisplayState(
      [{ name: machineId, path: `/skills/${machineId}` }],
      buildSkillDisplayMetadataMap([{ id: machineId, name: displayName }]),
    );
    const prompt = `Load [skill ${machineId}] and follow its instructions.`;

    expect(reopened.displayNames[machineId]).toBe(displayName);
    expect(buildUserSkillPromptDisplayParts(prompt, reopened.displayNames)[0]).toEqual({
      type: "skill",
      machineName: machineId,
      displayName,
      source: prompt,
    });
  });

  test("is the model consumed by MessageList and SessionSurface production paths", () => {
    const messageListSource = readFileSync(
      new URL("../src/components/chat/message-list.tsx", import.meta.url),
      "utf8",
    );
    const sessionSurfaceSource = readFileSync(
      new URL("../src/react-app/domains/session/surface/session-surface.tsx", import.meta.url),
      "utf8",
    );
    const skillDisplayQuerySource = readFileSync(
      new URL("../src/react-app/domains/shared/skill-display-query.ts", import.meta.url),
      "utf8",
    );
    const newTaskDraftSource = readFileSync(
      new URL("../src/react-app/domains/session/chat/new-task-draft.tsx", import.meta.url),
      "utf8",
    );

    expect(messageListSource).toContain("buildUserSkillPromptDisplayParts(segment, skillDisplayNames)");
    // 会话视图的两处技能标题都经共享模型取名；入参形态随渲染重构调整过
    //（displayNames 现在来自闭包参数 s，机器名经 inputString 取出），按现值钉住。
    expect(messageListSource).toContain("skillToolSummaryTitle(name, s)");
    expect(messageListSource).toContain('skillToolSummaryTitle(inputString(p, "name"), s)');
    // 可见技能列表收敛 SSOT 在共享查询模块（首页 draft 与会话视图同一缓存键）；
    // SessionSurface 只消费该模块，不再各自拼装。
    expect(skillDisplayQuerySource).toContain("buildVisibleSessionSkillDisplayState(skills, displayState)");
    expect(skillDisplayQuerySource.match(/readExpertSkillDisplayState\(input.accountId\)/g)).toHaveLength(1);
    expect(sessionSurfaceSource).toContain("fetchSessionSkillDisplayState");
    expect(sessionSurfaceSource).toContain("skillDisplayStateQueryKey");
    expect(sessionSurfaceSource).not.toContain("buildVisibleSessionSkillDisplayState");
    expect(sessionSurfaceSource).not.toContain("readExpertSkillDisplayState");
    expect(sessionSurfaceSource).not.toContain("readExpertSkillDisplayMetadataMap");
    expect(sessionSurfaceSource).not.toContain("setKnownSkillDisplayNames({})");
    expect(sessionSurfaceSource).not.toContain("resolved = resolved.replace(/\\[skill");
    expect(newTaskDraftSource).not.toContain("resolved = resolved.replace(/\\[skill");
  });
});

describe("SkillTool component localized state titles", () => {
  test("renders the localized name while loading and after completion", () => {
    const loadingHtml = renderToStaticMarkup(
      <SkillTool part={skillPart("input-streaming")} skillDisplayNames={displayNames} />,
    );
    const completedHtml = renderToStaticMarkup(
      <SkillTool part={skillPart("output-available")} skillDisplayNames={displayNames} />,
    );

    expect(loadingHtml).toContain(`正在加载技能 ${displayName}`);
    expect(completedHtml).toContain(`加载技能 ${displayName}`);
    expect(completedHtml).toContain("已完成");
    expect(completedHtml).not.toContain(`加载技能 ${machineId}`);
  });
});
