import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  applyHomeWelcomeSkipChoice,
  composerGuideRequiredContentHeight,
  guideCardRequiredContentHeight,
  guideOverlayRequiredContentHeight,
  introGuideCardScale,
  introGuideRequiredContentHeight,
  sideGuideCardTopForHole,
  HOME_WELCOME_DISMISSED_KEY,
  HOME_WELCOME_RESHOW_ON_HOME_NAV,
  HOME_WELCOME_SESSION_CLOSED_KEY,
  readHomeWelcomeClosedThisSession,
  readHomeWelcomeDismissed,
  shouldShowHomeWelcome,
  writeHomeWelcomeDismissed,
} from "./home-welcome-dialog";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe("首页欢迎弹窗", () => {
  test("未记录时显示，直接退出写入后不再显示", () => {
    const storage = memoryStorage();
    expect(readHomeWelcomeDismissed(storage)).toBe(false);
    writeHomeWelcomeDismissed(storage);
    expect(storage.values.get(HOME_WELCOME_DISMISSED_KEY)).toBe("1");
    expect(readHomeWelcomeDismissed(storage)).toBe(true);
  });

  test("步骤卡所需内容区高度按卡顶+卡高+底边留白计算", () => {
    expect(guideCardRequiredContentHeight(500, 355)).toBe(500 + 355 + 8);
    expect(guideCardRequiredContentHeight(-10, 342)).toBe(342 + 8);
  });

  test("第四步卡+三角一体：对准高亮中心，触底则保留底留白不再居中", () => {
    const base = {
      arrowTop: 168,
      arrowHeight: 22,
      cardHeight: 430,
      extraBelow: 0,
      viewportHeight: 900,
      pad: 8,
    };
    // 三角中心 179；洞顶 200 高 300 → 中心 350；卡顶 350-179=171
    expect(sideGuideCardTopForHole({ ...base, holeTop: 200, holeHeight: 300 })).toBe(171);
    // 视口不够：理想 171 会让卡底超出 600-430-8=162，贴底留白
    expect(
      sideGuideCardTopForHole({ ...base, holeTop: 200, holeHeight: 300, viewportHeight: 600 }),
    ).toBe(162);
    // 含跳过确认 126 时底限更严
    expect(
      sideGuideCardTopForHole({
        ...base,
        holeTop: 200,
        holeHeight: 300,
        extraBelow: 126,
        viewportHeight: 600,
      }),
    ).toBe(600 - 430 - 126 - 8);
  });

  test("第五步最小高度取步骤卡与高亮洞底边较大值", () => {
    expect(
      guideOverlayRequiredContentHeight([
        { top: 80, height: 383 },
        { top: 400, height: 220 },
      ], 16),
    ).toBe(400 + 220 + 16);
  });

  test("第五步固有高度：洞在上、卡在下", () => {
    // 顶8 + 洞上2 + 场景200 + 洞下10 + 空隙0 + 三角13 + 白卡370（240+130）+ 底16 + 余量100
    expect(introGuideRequiredContentHeight(200)).toBe(8 + 2 + 200 + 10 + 0 + 13 + 370 + 16 + 100);
  });

  test("第五步洞下空间不足时等比例缩小，够高则保持 1", () => {
    // 外壳高 = 13 + 240 + 130 = 383
    expect(introGuideCardScale(383, 383)).toBe(1);
    expect(introGuideCardScale(500, 383)).toBe(1);
    expect(introGuideCardScale(306.4, 383)).toBeCloseTo(0.8, 5);
    // 低于下限时夹到 0.72，避免字缩没
    expect(introGuideCardScale(100, 383)).toBe(0.72);
  });

  test("第六步固有高度含三角下留白与洞边距", () => {
    // 顶8 + 白卡334（插画192+文案142）+ 三角13 + 三角下16 + 洞上10 + 会话框200 + 洞下12 + 底8 + 余量100
    expect(composerGuideRequiredContentHeight(200)).toBe(8 + 334 + 13 + 16 + 10 + 200 + 12 + 8 + 100);
  });

  test("步骤卡可见时上报窗口最小高度，离开后恢复", () => {
    const dialog = readFileSync(resolve(import.meta.dir, "./home-welcome-dialog.tsx"), "utf8");
    expect(dialog).toContain("setDesktopGuideMinimumContentHeight");
    expect(dialog).toContain("guideCardRequiredContentHeight(cardTop, guideCardHeight)");
    const taskStep = readFileSync(resolve(import.meta.dir, "./home-guide-task-step.tsx"), "utf8");
    expect(taskStep).toContain("requiredContentHeight(cardTop, CARD_HEIGHT + skipBelowHeight)");
    expect(dialog).toContain("guideOverlayRequiredContentHeight");
    expect(dialog).toContain("setDesktopGuideMinimumContentHeight(null)");
  });

  test("勾选不再提示：持久关闭；取消勾选：本进程关闭、重启后再展示", () => {
    const persistent = memoryStorage();
    const session = memoryStorage();
    expect(shouldShowHomeWelcome(persistent, session)).toBe(true);

    applyHomeWelcomeSkipChoice(persistent, session, true);
    expect(readHomeWelcomeDismissed(persistent)).toBe(true);
    expect(readHomeWelcomeClosedThisSession(session)).toBe(true);
    expect(shouldShowHomeWelcome(persistent, session)).toBe(false);

    // 同进程再进新建任务：正式口径不弹；TEMP 联调（RESHOW_ON_HOME_NAV）则仍弹。
    const sessionSameRun = memoryStorage();
    sessionSameRun.values.set(HOME_WELCOME_SESSION_CLOSED_KEY, "1");
    applyHomeWelcomeSkipChoice(persistent, sessionSameRun, false);
    expect(readHomeWelcomeDismissed(persistent)).toBe(false);
    expect(shouldShowHomeWelcome(persistent, sessionSameRun)).toBe(HOME_WELCOME_RESHOW_ON_HOME_NAV);

    // 模拟重启：sessionStorage 清空，未勾选不再提示 → 再展示。
    const sessionAfterRestart = memoryStorage();
    expect(shouldShowHomeWelcome(persistent, sessionAfterRestart)).toBe(true);
  });

  test("挂在新建任务首页", () => {
    const draft = readFileSync(resolve(import.meta.dir, "../chat/new-task-draft.tsx"), "utf8");
    const dialog = readFileSync(resolve(import.meta.dir, "./home-welcome-dialog.tsx"), "utf8");
    const sidebar = readFileSync(resolve(import.meta.dir, "../sidebar/app-sidebar.tsx"), "utf8");
    const hero = readFileSync(resolve(import.meta.dir, "./welcome-hero.tsx"), "utf8");
    const moduleNav = readFileSync(resolve(import.meta.dir, "../../../shell/module-nav.tsx"), "utf8");
    const brand = readFileSync(resolve(import.meta.dir, "../../../shell/brand.ts"), "utf8");
    expect(draft).toContain("<HomeWelcomeDialog");
    expect(draft).not.toContain("onSendIntro");
    expect(draft).not.toContain("onShowIntro");
    expect(brand).toContain('HOME_WELCOME_TITLE = "欢迎来到 Mobile Work"');
    expect(brand).toContain('HOME_WELCOME_START = "开始体验"');
    expect(brand).toContain('HOME_WELCOME_SKIP = "跳过"');
    expect(brand).toContain('HOME_WELCOME_SKIP_TITLE = "确认跳过指引，直接开始？"');
    expect(brand).toContain('HOME_WELCOME_SKIP_MUTE = "不再提示"');
    expect(brand).toContain('HOME_WELCOME_SKIP_CONTINUE = "继续看指引"');
    expect(brand).toContain('HOME_WELCOME_SKIP_START = "直接退出"');
    expect(brand).toContain('HOME_WELCOME_SKIP_BODY = "跳过并不再提示后将不再进行指引"');
    expect(brand).toContain("超级数智员工");
    expect(brand).not.toContain("超级数字员工");
    expect(brand).toContain('HOME_GUIDE_TASK_NEXT = "下一步(1/6)"');
    expect(dialog).toContain("WELCOME_CARD_WIDTH");
    expect(dialog).toContain("SKIP_POPOVER_WIDTH");
    expect(dialog).toContain("SKIP_BESIDE_GAP");
    expect(dialog).toContain("SKIP_BESIDE_TOP");
    // 第一步独立；第二～四步共用 NewTaskGuideStep，侧栏步样式对齐第一步。
    const taskStep = readFileSync(resolve(import.meta.dir, "./home-guide-task-step.tsx"), "utf8");
    expect(dialog).toContain("<HomeGuideTaskStep");
    expect(dialog).toContain('from "./home-guide-task-step"');
    expect(dialog).toContain("function NewTaskGuideStep");
    expect(dialog).toContain('type GuideCardStep = "capability" | "workspace" | "scenes"');
    expect(dialog).toContain('resume !== "intro"');
    expect(dialog).toContain('resume !== "scenes"');
    expect(dialog).toContain("SIDE_ART_WIDTH = 418");
    expect(dialog).toContain("SIDE_ART_HEIGHT = 266");
    expect(dialog).toContain("SIDE_BODY_HEIGHT = 137");
    expect(dialog).toContain("SIDE_CARD_BORDER_GAP = 36");
    expect(dialog).toContain("SIDE_SKIP_TOP_GAP = 14");
    expect(dialog).toContain("SIDE_SCENES_ARROW_TOP = 168");
    expect(dialog).toContain('SIDE_SCENES_ARROW_FILL = "#D1E6FD"');
    expect(dialog).toContain("SIDE_SCENES_BODY_HEIGHT = 159");
    expect(dialog).toContain("px-5 pt-[15px] pb-5");
    expect(dialog).not.toContain("SIDE_SCENES_CARD_NUDGE_Y");
    expect(dialog).toContain("sideGuideCardTopForHole");
    expect(dialog).toContain("top: arrowTop");
    expect(dialog).toContain("SIDE_SHOT_LEFT = 16");
    expect(dialog).toContain("SIDE_SHOT_TOP = 16");
    expect(dialog).toContain("SIDE_SHOT_RIGHT = 15");
    expect(dialog).toContain("SIDE_SHOT_BOTTOM = 15");
    expect(dialog).toContain("right: SIDE_SHOT_RIGHT");
    expect(dialog).toContain("bottom: SIDE_SHOT_BOTTOM");
    expect(dialog).toContain('SIDE_SHOT_RADIUS = "15.86px 15.86px 34.25px 0"');
    expect(dialog).toContain("borderRadius: SIDE_SHOT_RADIUS");
    expect(dialog).toContain("SCHEDULE_GUIDE_TARGET");
    expect(dialog).toContain("TASKS_GUIDE_TARGET");
    expect(dialog).toContain("WORKSPACE_GUIDE_TARGET");
    expect(dialog).toContain("skipConfirm={inlineSkipConfirm}");
    expect(dialog).not.toContain("CAPABILITY_SHOT_WIDTH");
    expect(dialog).not.toContain("CAPABILITY_SHOT_HEIGHT");
    expect(dialog).toContain("HOME_GUIDE_TASK_FRAME_SRC");
    expect(taskStep).toContain("ART_WIDTH = 416");
    expect(taskStep).toContain("ART_HEIGHT = 268");
    expect(taskStep).toContain("BODY_HEIGHT = 142");
    expect(taskStep).toContain("gap-4");
    expect(taskStep).toContain("px-5 py-5");
    expect(taskStep).toContain("HOME_GUIDE_TASK_FRAME_SRC");
    expect(taskStep).toContain("HOME_GUIDE_TASK_SHOT_SRC");
    expect(taskStep).toContain("SHOT_LEFT = 18");
    expect(taskStep).toContain("SHOT_TOP = 5");
    expect(taskStep).toContain("SHOT_RIGHT = 8");
    expect(taskStep).toContain("SHOT_WIDTH = ART_WIDTH - SHOT_LEFT - SHOT_RIGHT");
    expect(taskStep).toContain("SHOT_HEIGHT = ART_HEIGHT - SHOT_TOP");
    expect(taskStep).toContain("CARD_LEFT_GAP = 36");
    expect(taskStep).toContain("ARROW_LEFT = 7");
    expect(taskStep).toContain("anchor.left + anchor.width + CARD_LEFT_GAP - PANEL_LEFT");
    expect(taskStep).toContain("SKIP_TOP_GAP = 14");
    expect(taskStep).toContain("SKIP_LEFT_INSET = 7");
    expect(taskStep).toContain('fill="#F1F7FD"');
    expect(taskStep).toContain("pointer-events-none absolute z-10 top-[61.5px]");
    // 侧向三角仍用旋转方块；顶三角已改 SVG（见下）。
    expect(dialog).toContain("border-b-0 border-l-0");
    expect(taskStep).toContain("rounded-[4px]");
    expect(taskStep).toContain("x: anchor.left - 8,");
    expect(taskStep).toContain("y: anchor.top - 9,");
    expect(taskStep).toContain("SkipConfirmPopover");
    expect(dialog).toContain("HOME_GUIDE_CAPABILITY_SHOT_SRC");
    expect(dialog).toContain("CAPABILITY_GUIDE_TARGET");
    expect(dialog).toContain("h-[298px]");
    expect(dialog).toContain("h-[112px]");
    expect(dialog).toContain("w-[342px]");
    expect(dialog).toContain("SkipConfirmPopover");
    // 顶三角用 SVG，避免旋转方块右斜透出黑线（第一步～三步 arrow=top）。
    expect(dialog).toContain('arrow="top"');
    expect(dialog).toContain('d="M1 8 L8 1 L15 8 Z"');
    expect(taskStep).toContain('d="M1 8 L8 1 L15 8 Z"');
    expect(taskStep).not.toContain("rotate-45 rounded-tr-[2px]");
    expect(dialog).not.toContain('arrow="top" ? (\n        <span');
    expect(dialog).toContain('arrow={resume === "welcome" ? "left" : "none"}');
    expect(dialog).toContain("showTaskStep");
    expect(dialog).toContain("continueGuide");
    // 直接退出须先写 stepRef=closed，避免 Dialog onOpenChange(false) 误走 continueGuide 残留遮罩。
    expect(dialog).toMatch(/const startDirectly[\s\S]*?stepRef\.current = "closed"[\s\S]*?setStep\("closed"\)/);
    expect(dialog).toContain('if (current === "closed") return');
    expect(dialog).toContain("welcomeDialogMounted");
    expect(dialog).toContain("不用 DialogTitle/Description");
    expect(dialog).not.toContain("left-[calc(50%+287.5px)]");
    expect(brand).toContain('HOME_GUIDE_TASK_BODY = "一键发起新的智能任务，快速开始处理当前工作。"');
    expect(brand).toContain('HOME_GUIDE_CAPABILITY_TITLE = "找到你需要的能力"');
    expect(brand).toContain('HOME_GUIDE_CAPABILITY_BODY = "从专家工作区快速找到适合当前工作的能力"');
    expect(brand).toContain('HOME_GUIDE_CAPABILITY_NEXT = "下一步(2/6)"');
    expect(brand).toContain('HOME_GUIDE_CAPABILITY_SHOT_FILE = "home-guide-capability-shot.png"');
    expect(moduleNav).toContain('entry.id === "expert-workspace"');
    expect(moduleNav).toContain('entry.id === "automation"');
    expect(moduleNav).toContain('data-home-guide={guideAttr}');
    expect(moduleNav).toContain('"schedule"');
    expect(brand).toContain('HOME_GUIDE_WORKSPACE_TITLE = "定时自动任务"');
    expect(brand).toContain('HOME_GUIDE_WORKSPACE_BODY = "设置任务周期，让AI助手按时执行任务"');
    expect(brand).toContain('HOME_GUIDE_WORKSPACE_NEXT = "下一步(3/6)"');
    expect(brand).toContain('HOME_GUIDE_WORKSPACE_SHOT_FILE = "home-guide-schedule-shot.png"');
    expect(brand).toContain('HOME_GUIDE_SCENES_TITLE = "继续你的工作"');
    expect(brand).toContain("HOME_GUIDE_SCENES_BODY =");
    expect(brand).toContain("查看历史任务与工作空间，随时接着上一次继续处理，并持续沉淀资料与成果。");
    expect(brand).toContain('HOME_GUIDE_SCENES_NEXT = "下一步(4/6)"');
    expect(brand).toContain('HOME_GUIDE_SCENES_SHOT_FILE = "home-guide-history-shot.png"');
    expect(brand).toContain('HOME_GUIDE_INTRO_TITLE = "场景和能力直达"');
    expect(brand).toContain("HOME_GUIDE_INTRO_BODY =");
    expect(brand).toContain("通过场景分类与常用能力入口，快速进入日常办公、开发、设计、分析及常见办公任务");
    expect(brand).toContain('HOME_GUIDE_INTRO_NEXT = "下一步(5/6)"');
    expect(brand).toContain('HOME_GUIDE_INTRO_SHOT_FILE = "home-guide-intro-shot.png"');
    expect(brand).toContain('HOME_GUIDE_COMPOSER_TITLE = "在这里开始你的新任务吧"');
    expect(brand).toContain("输入需求，也可引用文件、调用技能，让MobileWork直接开始处理并交付结果。");
    expect(brand).toContain('HOME_GUIDE_COMPOSER_DONE = "我知道了"');
    expect(brand).toContain('HOME_GUIDE_COMPOSER_SHOT_FILE = "home-guide-composer-shot.png"');
    expect(brand).not.toContain("HOME_GUIDE_INTRO_PROMPT");
    expect(brand).not.toContain("HOME_GUIDE_INTRO_SKILL");
    expect(brand).not.toContain("HOME_GUIDE_INTRO_DONE");
    // 第五步：高亮场景区；卡宽/padding 对齐 SIDE_*；圆角 10.7px；卡在洞下方。
    expect(dialog).toContain('INTRO_GUIDE_TARGET = "[data-home-guide=\'scenes\']"');
    expect(dialog).toContain('COMPOSER_GUIDE_TARGET = "[data-home-guide=\'composer\']"');
    expect(dialog).toContain("INTRO_CARD_WIDTH = SIDE_ART_WIDTH");
    expect(dialog).toContain("INTRO_ART_HEIGHT = 240");
    expect(dialog).toContain("INTRO_BODY_HEIGHT = 130");
    expect(dialog).toContain("INTRO_HOLE_TO_ARROW_PAD = 0");
    expect(dialog).toContain("INTRO_HOLE_TOP = 2");
    expect(dialog).toContain("INTRO_CARD_BOTTOM_PAD = 16");
    expect(dialog).toContain("INTRO_ARROW_NUDGE_Y = 4");
    expect(dialog).toContain('INTRO_ARROW_FILL = "#f0f3fd"');
    expect(dialog).toContain("INTRO_SHOT_RIGHT = 0");
    expect(dialog).toContain("INTRO_SHOT_TOP = 8");
    expect(dialog).toContain("INTRO_SHOT_BOTTOM = 8");
    expect(dialog).toContain("left: SIDE_SHOT_LEFT");
    expect(dialog).toContain("top: INTRO_SHOT_TOP");
    expect(dialog).toContain("right: INTRO_SHOT_RIGHT");
    expect(dialog).toContain("bottom: INTRO_SHOT_BOTTOM");
    expect(dialog).toContain('INTRO_SHOT_RADIUS = "10.7px"');
    expect(dialog).toContain("borderRadius: INTRO_SHOT_RADIUS");
    expect(dialog).toContain("px-5 pt-2 pb-2.5");
    expect(dialog).toContain("flex flex-col gap-1");
    expect(hero).toContain('data-home-guide="scenes" className="mt-4 flex w-full min-w-0 flex-col items-start"');
    expect(dialog).toContain("HOME_GUIDE_INTRO_SHOT_SRC");
    expect(dialog).toContain("HOME_GUIDE_COMPOSER_SHOT_SRC");
    // 第五步跳过确认在卡左侧（非卡下）；短窗不把卡顶上推叠进高亮。
    expect(dialog).toContain("INTRO_SKIP_BESIDE_GAP = 23");
    expect(dialog).toContain("INTRO_SKIP_BESIDE_TOP = 250");
    expect(dialog).toContain("introGuideCardScale(availableBelow)");
    expect(dialog).toContain("origin-top-left");
    expect(dialog).toContain('arrow="right"');
    expect(dialog).toContain("hole.y + hole.height + INTRO_HOLE_TO_ARROW_PAD");
    expect(dialog).not.toContain("INTRO_CARD_HEIGHT - skipBelowHeight");
    // 第六步：559×(192+142)，插画铺满无 padding，文案区上 padding 10，三角 left 383.5 朝下。
    expect(dialog).toContain("COMPOSER_CARD_WIDTH = 559");
    expect(dialog).toContain("COMPOSER_ART_HEIGHT = 192");
    expect(dialog).toContain("COMPOSER_BODY_HEIGHT = 142");
    expect(dialog).toContain("px-5 pt-2.5");
    expect(dialog).toContain("COMPOSER_ARROW_LEFT = 383.5");
    expect(dialog).toContain("COMPOSER_CARD_SHIFT_X = 140");
    expect(dialog).toContain("COMPOSER_CARD_NUDGE_Y = 10");
    expect(dialog).toContain("COMPOSER_ARROW_TOP = COMPOSER_CARD_BODY_HEIGHT - 4");
    expect(dialog).toContain("COMPOSER_HOLE_LEFT = 16");
    expect(dialog).toContain("COMPOSER_HOLE_TOP = 10");
    expect(dialog).toContain("COMPOSER_HOLE_RIGHT = 16");
    expect(dialog).toContain("COMPOSER_HOLE_BOTTOM = 12");
    expect(dialog).toContain("HOME_GUIDE_COMPOSER_SHOT_SRC");
    expect(dialog).not.toContain("h-[173px]");
    expect(dialog).not.toContain("COMPOSER_SHOT_RADIUS");
    expect(dialog).toContain("{HOME_WELCOME_TITLE}");
    expect(dialog).toContain("startExperience");
    expect(dialog).toContain("setStep(\"task\")");
    expect(dialog).toContain("setStep(\"capability\")");
    expect(dialog).toContain("setStep(\"workspace\")");
    expect(dialog).toContain("setStep(\"scenes\")");
    expect(dialog).toContain("setStep(\"intro\")");
    expect(dialog).toContain("setStep(\"composer\")");
    expect(dialog).toContain("finishComposer");
    expect(dialog).toContain("showComposer");
    expect(dialog).toContain("applyHomeWelcomeSkipChoice(window.localStorage, window.sessionStorage, mute)");
    expect(dialog).toContain("shouldShowHomeWelcome(window.localStorage, window.sessionStorage)");
    expect(dialog).toContain("<ComposerGuideStep onDone={finishComposer} />");
    expect(dialog).toContain("onNext={showComposer}");
    expect(dialog).toContain("HOME_WELCOME_SKIP_MUTE");
    expect(dialog).toContain("ResizeObserver");
    expect(taskStep).toContain("HOME_GUIDE_TASK_TITLE");
    expect(dialog).toContain("HOME_GUIDE_CAPABILITY_BODY");
    expect(sidebar).toContain("data-home-guide=\"new-task\"");
    expect(sidebar).toContain("data-home-guide=\"tasks\"");
    expect(sidebar).toContain("data-home-guide=\"workspace\"");
    expect(dialog).toContain("TASKS_GUIDE_TARGET");
    expect(dialog).toContain("WORKSPACE_GUIDE_TARGET");
    expect(dialog).toContain("SCHEDULE_GUIDE_TARGET");
    expect(moduleNav).toContain('"capability"');
    expect(hero).toContain("data-home-guide=\"scenes\"");
    expect(dialog).toContain("setDontShowAgain(true)");
    expect(dialog).toContain("focusComposer");
    expect(dialog).toContain("setHomeGuideActive");
    expect(dialog).toContain("prepareDesktopGuideFromCollapsedSidebar");
    expect(dialog).toContain("guideChromeReady");
    expect(dialog).toContain("if (guideVisible && (!guideChromeReady || !sidebarVisible)) return null");
    expect(dialog).toContain("setHomeGuideActive(true)");
    expect(dialog).toContain("setSidebarOpen(true)");
    expect(dialog).toContain("await prepareDesktopGuideFromCollapsedSidebar()");
    expect(dialog).toContain("if (!visuallyDocked)");
    expect(dialog).toContain("SIDEBAR_MIN_WIDTH");
    expect(dialog).toContain("visuallyDocked");
    expect(dialog).toContain("sidebarOpen && window.innerWidth >= SIDEBAR_MIN_WIDTH");
    expect(dialog).toContain("useBootOverlayVisible");
    expect(dialog).toContain("guideChromeAllowed");
    expect(dialog).toContain("bootOverlayVisible || !guideChromeAllowed");
    expect(dialog).toContain("homeGuideExpandPromise");
    expect(dialog).toContain("useSidebar");
    expect(dialog).toContain("SIDEBAR_REVEAL_MS");
    expect(dialog).toContain("!guideChromeReady || !sidebarVisible");
    expect(dialog).toContain("菜单栏未显示时不渲染欢迎框");
    expect(dialog).not.toContain("homeGuideWidthPrepared");
    expect(draft).toContain("guideChromeAllowed={props.guideChromeAllowed === true}");
    expect(dialog).not.toContain("revealDesktopMainWindowAfterGuideLayout");
    expect(dialog).not.toContain("takeHomeGuideExpandSidebarDecision");
    const sessionMemory = readFileSync(
      resolve(import.meta.dir, "../../../shell/session-memory.ts"),
      "utf8",
    );
    expect(sessionMemory).toContain("resolveNewTaskGuideChromeGate");
    expect(sessionMemory).toContain("return \"blocked\"");
    expect(dialog).toContain("bg-[var(--mw-dialog-overlay)]");
    expect(dialog).toContain("dark:bg-[var(--mw-dialog-surface)] dark:[background-image:none]");
    expect(dialog).toContain("dark:mix-blend-multiply");
    expect(dialog).toContain("bg-[var(--mw-dialog-surface)]");
    expect(dialog).toContain("bg-[var(--mw-guide-card-art)]");
    expect(dialog).toContain("GuideArrowUp fill={INTRO_ARROW_FILL}");
    expect(dialog).toContain('GuideArrowUp fill="var(--mw-dialog-surface)"');
    expect(dialog).not.toContain('GuideArrowUp fill="#FFFFFF"');
    expect(dialog).not.toContain('background: "linear-gradient(265deg, #FCFDFE 35%, #F9FCFE 80%)"');
    expect(dialog).not.toContain("bg-white");
  });
});

describe("新手指引深色背景 token", () => {
  test("步骤卡插画顶区与遮罩有浅色/深色取值", () => {
    const css = readFileSync(resolve(import.meta.dir, "../../../../app/index.css"), "utf8");
    expect(css).toContain("--mw-guide-card-art: #c9d7ff;");
    const dark = css.slice(css.indexOf('[data-theme="dark"]'));
    expect(dark).toContain("--mw-guide-card-art: #2c4056;");
    expect(dark).toContain("--mw-guide-backdrop: rgba(0, 0, 0, 0.45);");
  });
});