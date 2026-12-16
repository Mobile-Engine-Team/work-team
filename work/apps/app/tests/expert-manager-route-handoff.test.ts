import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const sessionRouteSource = readFileSync(
  new URL("../src/react-app/shell/session-route.tsx", import.meta.url),
  "utf8",
);
const sessionSendControllerSource = readFileSync(
  new URL("../src/react-app/domains/session/chat/session-send-controller.ts", import.meta.url),
  "utf8",
);
const myExpertsSource = readFileSync(
  new URL("../src/react-app/domains/experts/my-experts-page.tsx", import.meta.url),
  "utf8",
);
const skillsSource = readFileSync(
  new URL("../src/react-app/domains/experts/tabs-skills.tsx", import.meta.url),
  "utf8",
);

describe("expert manager route handoff", () => {
  test("commits a matching handoff without preparing or navigating again", () => {
    const effectStart = sessionRouteSource.indexOf(
      "const pending = peekPendingManagerComposerHandoff();",
    );
    const effectEnd = sessionRouteSource.indexOf(
      "// 技能「试一试」hand-off",
      effectStart,
    );

    expect(effectStart).toBeGreaterThan(-1);
    expect(effectEnd).toBeGreaterThan(effectStart);

    const handoffEffect = sessionRouteSource.slice(effectStart, effectEnd);
    expect(handoffEffect).toContain("managerHandoffMatchesRoute");
    expect(handoffEffect).toContain("clearPendingManagerComposerHandoff()");
    expect(handoffEffect).toContain("replaceComposerContent");
    expect(handoffEffect).toContain("consumePendingManagerComposerHandoff(requestId)");
    expect(handoffEffect).not.toContain("prepareExpertManagerForSession");
    expect(handoffEffect).not.toContain("prepareMobileWorkSkillCreatorRuntime");
    expect(handoffEffect).not.toContain("navigateToWorkspaceSession");
  });

  test("all three entry families use canonical workspace navigation state", () => {
    for (const source of [myExpertsSource, skillsSource]) {
      expect(source).toContain("workspaceSessionRoute(workspaceId)");
      expect(source).toContain("managerHandoffNavigationState(handoff)");
      expect(source).not.toContain('navigate: () => navigate("/session")');
    }
    expect(myExpertsSource).not.toContain("ExpertManagerInstallDialog");
    expect(myExpertsSource).toContain("confirmInstall: confirmExpertManagerInstall");
    expect(myExpertsSource).toContain("confirmRuntimeEnable: confirmExpertManagerRuntimeEnable");
    expect(skillsSource).not.toContain("confirmMobileWorkSkillCreatorRuntimeEnable");
    expect(skillsSource).not.toContain("mobileWorkSkillCreatorConflict");
  });

  test("clears deleted expert selections through the shared cleanup before refreshing", () => {
    const successStart = myExpertsSource.indexOf("if (result.ok)");
    const successEnd = myExpertsSource.indexOf("return;", successStart);
    const successBlock = myExpertsSource.slice(successStart, successEnd);

    expect(successStart).toBeGreaterThan(-1);
    // 与 catalog 卸载共用同一个清理入口，不得再引入第二份 personal 专属实现。
    expect(successBlock).toContain("clearExpertSelectionEverywhere({");
    expect(successBlock).toContain('packageSource: "my-experts"');
    expect(successBlock.indexOf("clearExpertSelectionEverywhere({")).toBeLessThan(
      successBlock.indexOf("refreshItems()"),
    );
    expect(myExpertsSource).not.toContain("clearMyExpertDraftReferences");
  });

  test("stops a missing my-expert send and disables retrying it as the default agent", () => {
    const inspectStart = sessionRouteSource.indexOf("const inspected = await inspectMyExpertPackage(slug)");
    const syncStart = sessionRouteSource.indexOf("const synced = await syncMyExpertPackage", inspectStart);
    const syncFailureStart = sessionRouteSource.indexOf("if (!synced.ok)", syncStart);
    const sourcePreparationBlock = sessionRouteSource.slice(inspectStart, syncFailureStart);

    expect(inspectStart).toBeGreaterThan(-1);
    expect(sourcePreparationBlock).toContain("throwIfSourceNotFound(inspected)");
    expect(sourcePreparationBlock).toContain("throwIfSourceNotFound(synced)");
    expect(sessionRouteSource).toContain("myExpertSourceNotFoundError(result)");
    expect(sessionRouteSource).toContain("clearExpertSelectionEverywhere({");
    expect(sessionRouteSource).not.toContain("clearMyExpertDraftReferences");
    expect(sessionSendControllerSource).toContain("expertSelectionCleared?: boolean");
    expect(sessionSendControllerSource).toContain(
      "expertSelectionCleared: result.error instanceof MyExpertSourceNotFoundError",
    );
    expect(sessionRouteSource).toContain(
      "if (request.expertSelectionCleared) return [back]",
    );
  });
});
