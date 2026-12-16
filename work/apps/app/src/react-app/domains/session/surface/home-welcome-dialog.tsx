/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { useSidebar } from "@/components/ui/sidebar";
import {
  prepareDesktopGuideFromCollapsedSidebar,
  setDesktopGuideMinimumContentHeight,
  setDesktopGuideSidebarWidthMinimum,
} from "@/app/lib/desktop";
import { cn } from "@/lib/utils";
import { useBootOverlayVisible } from "@/react-app/shell/boot-state";
import { SIDEBAR_MIN_WIDTH } from "@/react-app/shell/sidebar-responsive";
import { useUiStateStore } from "@/react-app/shell/ui-state-store";
import {
  HOME_GUIDE_CAPABILITY_BODY,
  HOME_GUIDE_CAPABILITY_NEXT,
  HOME_GUIDE_CAPABILITY_SHOT_SRC,
  HOME_GUIDE_CAPABILITY_TITLE,
  HOME_GUIDE_TASK_FRAME_SRC,
  HOME_GUIDE_TASK_SHOT_SRC,
  HOME_GUIDE_SCENES_BODY,
  HOME_GUIDE_SCENES_NEXT,
  HOME_GUIDE_SCENES_SHOT_SRC,
  HOME_GUIDE_SCENES_TITLE,
  HOME_GUIDE_COMPOSER_BODY,
  HOME_GUIDE_COMPOSER_DONE,
  HOME_GUIDE_COMPOSER_SHOT_SRC,
  HOME_GUIDE_COMPOSER_TITLE,
  HOME_GUIDE_INTRO_BODY,
  HOME_GUIDE_INTRO_NEXT,
  HOME_GUIDE_INTRO_SHOT_SRC,
  HOME_GUIDE_INTRO_TITLE,
  HOME_GUIDE_WORKSPACE_BODY,
  HOME_GUIDE_WORKSPACE_NEXT,
  HOME_GUIDE_WORKSPACE_SHOT_SRC,
  HOME_GUIDE_WORKSPACE_TITLE,
  HOME_WELCOME_ART_SRC,
  HOME_WELCOME_BODY,
  HOME_WELCOME_SKIP,
  HOME_WELCOME_SKIP_BODY,
  HOME_WELCOME_SKIP_CONTINUE,
  HOME_WELCOME_SKIP_MUTE,
  HOME_WELCOME_SKIP_START,
  HOME_WELCOME_SKIP_TITLE,
  HOME_WELCOME_START,
  HOME_WELCOME_TITLE,
} from "@/react-app/shell/brand";
import { HomeGuideTaskStep } from "./home-guide-task-step";

/** 本机不再展示首页新手指引。跳过确认勾选「不再提示」后点「直接退出」，或第六步勾选后点「我知道了」时写入。 */
export const HOME_WELCOME_DISMISSED_KEY = "mobilework.home-welcome-dismissed";
/** 本次进程内已关闭指引（未勾选「不再提示」时也抑制，重启后再看）。 */
export const HOME_WELCOME_SESSION_CLOSED_KEY = "mobilework.home-welcome-session-closed";
/**
 * TEMP(联调)：true = 切回新建任务首页就再弹（忽略本进程已关）。
 * 正式口径 false：本进程关过则等重启再弹。
 */
export const HOME_WELCOME_RESHOW_ON_HOME_NAV = false;
/** 与侧栏 width 过渡一致，等菜单栏铺开后再露欢迎框。 */
const SIDEBAR_REVEAL_MS = 100;
/**
 * 同一次「稳定新建任务 + 指引」周期内共用一次加宽 Promise，避免：
 * - Strict Mode 双挂载各跑一遍 +258
 * - gate/boot 抖动把欢迎框藏了又亮（看起来像渲染两遍）
 */
let homeGuideExpandPromise: Promise<void> | null = null;
const FOCUS_PROMPT_EVENT = "openwork:focusPrompt";
const NEW_TASK_GUIDE_TARGET = "[data-home-guide='new-task']";
const CAPABILITY_GUIDE_TARGET = "[data-home-guide='capability']";
/** 第三步高亮侧栏「定时任务」（module-nav automation）。 */
const SCHEDULE_GUIDE_TARGET = "[data-home-guide='schedule']";
const TASKS_GUIDE_TARGET = "[data-home-guide='tasks']";
const WORKSPACE_GUIDE_TARGET = "[data-home-guide='workspace']";
/** 第五步高亮首页场景 Tab + 快捷能力。 */
const INTRO_GUIDE_TARGET = "[data-home-guide='scenes']";
/** 第六步高亮会话框。 */
const COMPOSER_GUIDE_TARGET = "[data-home-guide='composer']";
/** 侧栏步骤（对齐第一步 HomeGuideTaskStep）：白卡左缘相对目标右缘、三角槽、跳过确认间距。 */
const SIDE_PANEL_LEFT = 18;
const SIDE_CARD_BORDER_GAP = 36;
const SIDE_ARROW_LEFT = 7;
const SIDE_ARROW_HEIGHT = 22;
const SIDE_CARD_TOP_OFFSET = -48;
/** 第二/三步三角相对卡顶（对齐小高亮项）。 */
const SIDE_ARROW_TOP = 61.5;
/**
 * 第四步三角相对卡顶：插画区 16～251、中心 133.5，再靠下对准插画下半。
 * 卡与三角一体，三角中心对齐高亮框中心；触底则停在底留白。
 */
const SIDE_SCENES_ARROW_TOP = 168;
const SIDE_SCENES_ARROW_FILL = "#D1E6FD";
const SIDE_SKIP_LEFT_INSET = 7;
const SIDE_SKIP_TOP_GAP = 14;
/**
 * 第二～四步插画区 — MasterGo 299:51675 / 918:016701 / 299:51538：
 * 卡宽高、左右 padding、圆角对齐；背景框 418×266。
 * 文案区上 padding 15 / 下 20；第二/三步一行白底 137；第四步两行 159。
 */
const SIDE_ART_WIDTH = 418;
const SIDE_ART_HEIGHT = 266;
const SIDE_BODY_HEIGHT = 137;
const SIDE_SCENES_BODY_HEIGHT = 159;
const SIDE_CARD_WIDTH = SIDE_ART_WIDTH;
const SIDE_CARD_HEIGHT = SIDE_ART_HEIGHT + SIDE_BODY_HEIGHT;
const SIDE_SCENES_CARD_HEIGHT = SIDE_ART_HEIGHT + SIDE_SCENES_BODY_HEIGHT;
const SIDE_OUTER_WIDTH = SIDE_PANEL_LEFT + SIDE_CARD_WIDTH;
/** 插画相对背景：四边 padding 16/16/15/15 → 387×235。 */
const SIDE_SHOT_LEFT = 16;
const SIDE_SHOT_TOP = 16;
const SIDE_SHOT_RIGHT = 15;
const SIDE_SHOT_BOTTOM = 15;
/** 插画外框圆角 — 稿面量值。 */
const SIDE_SHOT_RADIUS = "15.86px 15.86px 34.25px 0";
/**
 * 第五步「场景和能力直达」— MasterGo 299:51949：
 * 卡宽 / 插画左右 padding 对齐 SIDE_*；插画上下 padding 8；说明卡在高亮下方，三角朝上。
 * 文案区上 8 / 下 10；标题→描述 gap-1（4）；卡底相对视口留 16，避免贴底。
 */
const INTRO_CARD_WIDTH = SIDE_ART_WIDTH;
/** 第五步背景框高度：低于 SIDE_ART 266，整体压矮步骤卡。 */
const INTRO_ART_HEIGHT = 240;
/** 第五步文案区：上 8 / 下 10 + 标题/描述(gap-1)/操作行。 */
const INTRO_BODY_HEIGHT = 130;
/** 第五步插画外框圆角 — MasterGo 299:51949。 */
const INTRO_SHOT_RADIUS = "10.7px";
/** 第五步插画右 padding 取消，贴齐背景框右缘。 */
const INTRO_SHOT_RIGHT = 0;
/** 第五步插画上下 padding。 */
const INTRO_SHOT_TOP = 8;
const INTRO_SHOT_BOTTOM = 8;
/** 第五步白卡内容高（插画 + 文案区）。 */
const INTRO_CARD_BODY_HEIGHT = INTRO_ART_HEIGHT + INTRO_BODY_HEIGHT;
/** 第五步朝上三角高度。 */
const INTRO_ARROW_HEIGHT = 13;
/** 第五步三角相对卡壳顶下移，贴进白卡上沿。 */
const INTRO_ARROW_NUDGE_Y = 4;
/** 第五步三角填充色。 */
const INTRO_ARROW_FILL = "#f0f3fd";
/** 第五步外壳高（朝上三角 + 白卡）。 */
const INTRO_CARD_HEIGHT = INTRO_ARROW_HEIGHT + INTRO_CARD_BODY_HEIGHT;
/** 高亮洞底到三角尖的空隙：贴紧，步骤框继续上移。 */
const INTRO_HOLE_TO_ARROW_PAD = 0;
/** 第五步卡底相对视口底留白，避免步骤框贴底。 */
const INTRO_CARD_BOTTOM_PAD = 16;
/**
 * 第五步跳过确认贴在步骤卡左侧（MasterGo 1116:011156：卡左 516、窗左 152 → 间距 22）。
 * 相对卡顶下移：对齐插画下半/文案区，避免贴窗底。
 */
const INTRO_SKIP_BESIDE_GAP = 23;
const INTRO_SKIP_BESIDE_TOP = 250;
/** 第五步窗口内容区高度下限额外余量。 */
const INTRO_MIN_HEIGHT_EXTRA = 100;
/** 第五步等比例缩放下限：再矮也不继续缩，避免字不可读。 */
const INTRO_CARD_SCALE_MIN = 0.72;
/**
 * 第六步「开始对话」— MasterGo 299:52302：
 * 卡宽 559（异于前步 418）；插画 559×192 铺满无 padding；文案区 152；三角朝下 left 383.5。
 */
const COMPOSER_CARD_WIDTH = 559;
const COMPOSER_ART_HEIGHT = 192;
/** 文案区：上 padding 10（原 20）。 */
const COMPOSER_BODY_HEIGHT = 142;
const COMPOSER_CARD_BODY_HEIGHT = COMPOSER_ART_HEIGHT + COMPOSER_BODY_HEIGHT;
const COMPOSER_ARROW_HEIGHT = 13;
const COMPOSER_CARD_HEIGHT = COMPOSER_CARD_BODY_HEIGHT + COMPOSER_ARROW_HEIGHT;
/** 三角相对白卡左缘 — 稿面 absolute 973.5 − 卡左 590。 */
const COMPOSER_ARROW_LEFT = 383.5;
/** 三角相对白卡底上移：卡整体下移后略收回，避免三角扎进高亮过深。 */
const COMPOSER_ARROW_TOP = COMPOSER_CARD_BODY_HEIGHT - 4;
const COMPOSER_ARROW_TO_HOLE_PAD = 16;
const COMPOSER_MIN_HEIGHT_EXTRA = 100;
const GUIDE_VIEWPORT_PAD = 8;

/**
 * 第四步：卡+三角一体，让三角中心对准高亮框中心。
 * 若居中会超出视口底（含卡下跳过确认），则贴底留白，不再居中。
 */
export function sideGuideCardTopForHole(input: {
  holeTop: number;
  holeHeight: number;
  arrowTop: number;
  arrowHeight: number;
  cardHeight: number;
  extraBelow: number;
  viewportHeight: number;
  pad?: number;
}): number {
  const pad = input.pad ?? GUIDE_VIEWPORT_PAD;
  const arrowCenterOnCard = input.arrowTop + input.arrowHeight / 2;
  const holeCenter = input.holeTop + input.holeHeight / 2;
  const ideal = holeCenter - arrowCenterOnCard;
  const maxTop = input.viewportHeight - input.cardHeight - input.extraBelow - pad;
  if (ideal > maxTop) return maxTop;
  const minTop = pad;
  if (ideal < minTop) return minTop;
  return ideal;
}

/** 步骤卡底边所需内容区高度：卡顶 + 卡高 + 底边留白。 */
export function guideCardRequiredContentHeight(
  cardTop: number,
  cardHeight: number,
  pad = GUIDE_VIEWPORT_PAD,
): number {
  return Math.ceil(Math.max(0, cardTop) + cardHeight + pad);
}

/** 多块指引内容（步骤卡 / 高亮洞）取最底边，再加留白，作为窗口内容区高度下限。 */
export function guideOverlayRequiredContentHeight(
  boxes: ReadonlyArray<{ top: number; height: number }>,
  pad = GUIDE_VIEWPORT_PAD,
): number {
  let bottom = 0;
  for (const box of boxes) {
    bottom = Math.max(bottom, Math.max(0, box.top) + Math.max(0, box.height));
  }
  return Math.ceil(bottom + pad);
}

/** 第五步高亮包住场景 Tab+快捷能力；顶沿收紧，避免高亮框头顶空一大截。 */
const INTRO_HOLE_LEFT = 12;
const INTRO_HOLE_TOP = 2;
const INTRO_HOLE_RIGHT = 12;
const INTRO_HOLE_BOTTOM = 10;
/** 第六步高亮包住会话框；四边略收，贴紧会话框。 */
const COMPOSER_HOLE_LEFT = 16;
const COMPOSER_HOLE_TOP = 10;
const COMPOSER_HOLE_RIGHT = 16;
const COMPOSER_HOLE_BOTTOM = 12;
/** 第六步步骤框相对会话框左缘的水平偏移；略减以整体左移。 */
const COMPOSER_CARD_SHIFT_X = 140;
/** 第六步步骤框相对锚点整体下移。 */
const COMPOSER_CARD_NUDGE_Y = 10;
/** 第六步卡顶到会话框顶 = 外壳（含三角）+ 三角下留白 + 洞上沿。 */
const COMPOSER_CARD_SHIFT_Y = COMPOSER_CARD_HEIGHT + COMPOSER_ARROW_TO_HOLE_PAD + COMPOSER_HOLE_TOP;

/**
 * 第五步理想排版所需内容区高度：
 * 顶留白 + 洞上沿 + 场景区 + 洞下沿 + 三角空隙 + 外壳（三角+白卡）+ 底留白。
 */
export function introGuideRequiredContentHeight(anchorHeight: number): number {
  return Math.ceil(
    GUIDE_VIEWPORT_PAD
      + INTRO_HOLE_TOP
      + Math.max(0, anchorHeight)
      + INTRO_HOLE_BOTTOM
      + INTRO_HOLE_TO_ARROW_PAD
      + INTRO_CARD_HEIGHT
      + INTRO_CARD_BOTTOM_PAD
      + INTRO_MIN_HEIGHT_EXTRA,
  );
}

/**
 * 第五步：洞下剩余高度不够时等比例缩小步骤卡（宽高同倍率），不上推叠进高亮。
 * 仍优先靠窗口下限拉高；缩放只兜底当前视口。
 */
export function introGuideCardScale(
  availableHeight: number,
  cardHeight = INTRO_CARD_HEIGHT,
  minScale = INTRO_CARD_SCALE_MIN,
): number {
  if (!(cardHeight > 0) || !(availableHeight > 0)) return 1;
  if (availableHeight >= cardHeight) return 1;
  const next = availableHeight / cardHeight;
  return Math.max(minScale, Math.min(1, next));
}

/**
 * 第六步理想排版所需内容区高度：
 * 顶留白 + 卡壳（含三角）+ 三角到洞的空隙 + 洞上沿 + 会话框 + 洞下沿 + 底留白。
 */
export function composerGuideRequiredContentHeight(anchorHeight: number): number {
  return Math.ceil(
    GUIDE_VIEWPORT_PAD
      + COMPOSER_CARD_HEIGHT
      + COMPOSER_ARROW_TO_HOLE_PAD
      + COMPOSER_HOLE_TOP
      + Math.max(0, anchorHeight)
      + COMPOSER_HOLE_BOTTOM
      + GUIDE_VIEWPORT_PAD
      + COMPOSER_MIN_HEIGHT_EXTRA,
  );
}

type WelcomeStep =
  | "welcome"
  | "task"
  | "capability"
  | "workspace"
  | "scenes"
  | "intro"
  | "composer"
  | "skip"
  | "closed";
type GuideResume = "welcome" | "task" | "capability" | "workspace" | "scenes" | "intro" | "composer";
/** 第二～四步共用步骤卡（样式对齐第一步）；第一步见 `HomeGuideTaskStep`。 */
type GuideCardStep = "capability" | "workspace" | "scenes";

export function readHomeWelcomeDismissed(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(HOME_WELCOME_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeHomeWelcomeDismissed(storage: Pick<Storage, "setItem">): void {
  storage.setItem(HOME_WELCOME_DISMISSED_KEY, "1");
}

export function clearHomeWelcomeDismissed(storage: Pick<Storage, "removeItem">): void {
  storage.removeItem(HOME_WELCOME_DISMISSED_KEY);
}

export function readHomeWelcomeClosedThisSession(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(HOME_WELCOME_SESSION_CLOSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markHomeWelcomeClosedThisSession(storage: Pick<Storage, "setItem">): void {
  storage.setItem(HOME_WELCOME_SESSION_CLOSED_KEY, "1");
}

/** 持久不再提示 → 不展示；本进程已关默认也不展示（TEMP 联调时可忽略，见 HOME_WELCOME_RESHOW_ON_HOME_NAV）。 */
export function shouldShowHomeWelcome(
  persistent: Pick<Storage, "getItem">,
  session: Pick<Storage, "getItem">,
): boolean {
  if (readHomeWelcomeDismissed(persistent)) return false;
  if (HOME_WELCOME_RESHOW_ON_HOME_NAV) return true;
  return !readHomeWelcomeClosedThisSession(session);
}

/**
 * 关闭指引：始终记入本进程已关（切到会话再回新建任务不再弹）。
 * 「不再提示」勾选 → 写入 localStorage，重启也不再弹；取消勾选 → 清持久标记，仅重启后再弹。
 */
export function applyHomeWelcomeSkipChoice(
  persistent: Pick<Storage, "setItem" | "removeItem">,
  session: Pick<Storage, "setItem">,
  dontShowAgain: boolean,
): void {
  markHomeWelcomeClosedThisSession(session);
  if (dontShowAgain) writeHomeWelcomeDismissed(persistent);
  else clearHomeWelcomeDismissed(persistent);
}

function focusComposer() {
  window.requestAnimationFrame(() => {
    window.dispatchEvent(new Event(FOCUS_PROMPT_EVENT));
  });
}

const WELCOME_FONT = { fontFamily: "var(--mw-font-family-cn)" } as const;

/** 稿面标 — MasterGo 299:51834，容器 32.61×31.52。 */
function WelcomeMark() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0.89 1.27 31.28 29.78"
      width="32.61"
      height="31.52"
      aria-hidden
      className="shrink-0"
    >
      <path d="M21.385258,12.237708C16.858189,11.172515,13.319906,7.6436057,12.242709,3.1193771L11.928352,1.7990793C11.808155,1.2942498,11.099365,1.2686743,10.943096,1.7635276L10.002515,4.7420373C9.0564518,7.7379036,6.7574773,10.115008,3.794889,11.160627L1.3359034,12.028504C0.89111674,12.185488,0.89111674,12.814512,1.3359034,12.971496L5.7940273,14.54495C7.5051932,15.148891,8.8511086,16.494806,9.4550495,18.205973L11.064445,22.765928C11.217196,23.198721,11.823531,23.214281,11.99828,22.789892L13.390927,19.407749C14.4196,16.909546,16.415335,14.933866,18.923801,13.930479L21.436724,12.925311C21.764771,12.794092,21.729181,12.318631,21.385258,12.237708" fill="#52A4FD" />
      <path d="M31.938082,24.4038134C29.199204,23.7593718,27.058543200000003,21.624382,26.4068394,18.8872237L26.2166533,18.088443C26.1439338,17.78302121,25.715117,17.76754791,25.620574,18.0669342L25.0515218,19.868933C24.4791536,21.6814318,23.088274,23.1195798,21.2959082,23.752179599999998L19.80822134,24.2772455C19.53912526,24.3722205,19.53912532,24.7527795,19.80822116,24.8477545L22.5053868,25.799696C23.540642300000002,26.1650801,24.3549209,26.9793587,24.720305,28.014614L25.6939898,30.773388C25.7864037,31.035228,26.1532369,31.044641,26.2589593,30.787886999999998L27.101511000000002,28.741689C27.7238569,27.230276,28.9312782,26.0349894,30.448900000000002,25.4279404L31.969217,24.8198133C32.167686,24.740425600000002,32.146156,24.4527721,31.938082,24.4038134" fill="#52A4FD" />
      <path d="M11.7903678,10.0370908C10.9924462,9.861078599999999,10.3619564,9.2502031,10.1608231,8.458240870000001L10.1166868,8.28445429C10.095446599999999,8.20082062,9.9783037,8.19635558,9.9507587,8.27812982L9.8900753,8.45828372C9.6514819,9.1666074,9.0936387,9.7214675,8.38404572,9.9562593L8.35102054,9.9671867C8.23914239,10.0042052,8.23914236,10.1624613,8.35102051,10.1994798L8.52170318,10.2559557C9.1474515,10.4630048,9.6460711,10.9418209,9.8782964,11.5586691L9.9215786,11.6736374C9.9664621,11.7928591,10.133451,11.797351599999999,10.1846795,11.6807153L10.2577281,11.5143991C10.5192037,10.9190753,11.0100169,10.454577,11.6188323,10.2262712L11.7989964,10.1587095C11.8582714,10.1364815,11.8521872,10.0507274,11.7903678,10.0370908" fill="#FFFFFF" />
      <path d="M24.94759196,23.50927269C24.74811155,23.46526965,24.59048909,23.31255078,24.54020578,23.11456022L24.52917171,23.071113572C24.52386165,23.050205156,24.49457592,23.049088895,24.48768967,23.069532454L24.47251883,23.11457093C24.41287047,23.29165184,24.27340966,23.43036687,24.09601143,23.48906481L24.087755136,23.49179667C24.059785597,23.50105131,24.05978559,23.54061532,24.087755129,23.54986995L24.1304258,23.56398892C24.28686288,23.61575121,24.41151777,23.73545521,24.46957409,23.88966727L24.48039466,23.91840935C24.49161553,23.94821477,24.53336275,23.9493379,24.54616988,23.92017883L24.56443202,23.87859976C24.62980092,23.72976881,24.75250423,23.61364424,24.90470809,23.55656779L24.94974911,23.53967738C24.96456784,23.53412038,24.96304679,23.51268184,24.94759196,23.50927269" fill="#FFFFFF" />
    </svg>
  );
}

/** 稿面箭头在 16×16 容器内朝左，再旋转 180°。 */
function StartArrow() {
  return (
    <span className="inline-flex size-4 rotate-180 items-center justify-center">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
        <path d="M13.572763671875,8.09312487Q13.572763671875,8.7331252,12.932764071875,8.7331252L3.972763541875,8.7331252Q3.332763671875,8.7331252,3.332763671875,8.09312487Q3.332763671875,7.453125,3.972763541875,7.453125L12.932764071875,7.453125Q13.572763671875,7.453125,13.572763671875,8.09312487Z" fill="#FFFFFF" />
        <path d="M3.3718681562499997,8.10839985L6.54722835625,11.28375955C6.78977105625,11.53488205,6.78630205625,11.93405535,6.53943205625,12.18092535C6.29256205625,12.42779355,5.89339015625,12.43126295,5.64226815625,12.18871875L2.0217881162499998,8.568239649999999C1.76440274725,8.319370750000001,1.76122999225,7.90776635,2.01474809625,7.65495965L5.63522815625,4.03512001C5.88635115625,3.792582035,6.28551955625,3.796052694,6.53238775625,4.04292059C6.77925535625,4.28978872,6.78272625625,4.68895721,6.54018835625,4.94008015L3.3718683562500003,8.108720349999999L3.3718681562499997,8.10839985Z" fill="#FFFFFF" />
      </svg>
    </span>
  );
}

/** 稿面「多边形 7」，外框 13×22。第三步用 #82A8FE，前两步用 #87B0FD。 */
function GuideArrow({ fill = "#87B0FD" }: { fill?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0.86 57 12.14 22" width="13" height="22" aria-hidden className="block">
      <path
        d="M12.52731,58.804407499999996L22,69.999998L0,70L9.4737654,58.8043275C10.27269,57.86019433,11.728436,57.86023247,12.52731,58.804407499999996"
        fill={fill}
        transform="matrix(0,1,1,0,-57,57)"
      />
    </svg>
  );
}

/** 第四/五步三角朝上，色 #8CA2FC；第六步朝下时与说明卡底同色（var(--mw-dialog-surface)）。 */
function GuideArrowUp({ fill = "#8CA2FC" }: { fill?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 57.86 22 12.14" width="22" height="13" aria-hidden className="block">
      <path
        d="M12.52731,58.804407499999996L22,69.999998L0,70L9.4737654,58.8043275C10.27269,57.86019433,11.728436,57.86023247,12.52731,58.804407499999996"
        fill={fill}
      />
    </svg>
  );
}

let guideArtPromise: Promise<void> | null = null;

function preloadGuideArt(): Promise<void> {
  if (guideArtPromise) return guideArtPromise;
  const load = (src: string) =>
    new Promise<void>((resolve) => {
      const image = new Image();
      image.onload = () => resolve();
      image.onerror = () => resolve();
      image.src = src;
    });
  guideArtPromise = Promise.all([
    load(HOME_GUIDE_TASK_FRAME_SRC),
    load(HOME_GUIDE_TASK_SHOT_SRC),
    load(HOME_GUIDE_CAPABILITY_SHOT_SRC),
    load(HOME_GUIDE_WORKSPACE_SHOT_SRC),
    load(HOME_GUIDE_SCENES_SHOT_SRC),
    load(HOME_GUIDE_INTRO_SHOT_SRC),
    load(HOME_GUIDE_COMPOSER_SHOT_SRC),
  ]).then(() => undefined);
  return guideArtPromise;
}

function NewTaskGuideStep({
  variant,
  onSkip,
  onNext,
  skipConfirm = null,
}: {
  variant: GuideCardStep;
  onSkip: () => void;
  onNext?: () => void;
  /** 对齐第一步：跳过确认挂在步骤卡下方（第二～四步侧栏卡）。 */
  skipConfirm?: {
    dontShowAgain: boolean;
    onMuteChange: (next: boolean) => void;
    onContinue: () => void;
    onStart: () => void;
  } | null;
}) {
  const workspace = variant === "workspace";
  const scenes = variant === "scenes";
  const targetSelector = scenes
    ? WORKSPACE_GUIDE_TARGET
    : workspace
      ? SCHEDULE_GUIDE_TARGET
      : CAPABILITY_GUIDE_TARGET;
  const title = scenes
    ? HOME_GUIDE_SCENES_TITLE
    : workspace
      ? HOME_GUIDE_WORKSPACE_TITLE
      : HOME_GUIDE_CAPABILITY_TITLE;
  const body = scenes
    ? HOME_GUIDE_SCENES_BODY
    : workspace
      ? HOME_GUIDE_WORKSPACE_BODY
      : HOME_GUIDE_CAPABILITY_BODY;
  const nextLabel = scenes
    ? HOME_GUIDE_SCENES_NEXT
    : workspace
      ? HOME_GUIDE_WORKSPACE_NEXT
      : HOME_GUIDE_CAPABILITY_NEXT;
  const shotSrc = scenes
    ? HOME_GUIDE_SCENES_SHOT_SRC
    : workspace
      ? HOME_GUIDE_WORKSPACE_SHOT_SRC
      : HOME_GUIDE_CAPABILITY_SHOT_SRC;
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const loadedCount = useRef(0);
  const frameRef = useRef<HTMLImageElement>(null);
  const shotRef = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const ready = [frameRef.current, shotRef.current].every(
      (image) => image !== null && image.complete && image.naturalWidth > 0,
    );
    if (ready) setCardReady(true);
  }, []);

  useLayoutEffect(() => {
    const target = document.querySelector(targetSelector);
    if (!target) {
      setAnchor(null);
      return;
    }
    if (workspace || scenes) target.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      const rect = target.getBoundingClientRect();
      // 侧栏步骤高亮左边/宽度跟第一步「新建任务」按钮一致。
      const widthTarget = document.querySelector(NEW_TASK_GUIDE_TARGET);
      const widthRect = widthTarget?.getBoundingClientRect();
      if (scenes) {
        const boxes = [
          ...document.querySelectorAll(TASKS_GUIDE_TARGET),
          ...document.querySelectorAll(WORKSPACE_GUIDE_TARGET),
        ]
          .map((node) => node.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0);
        if (boxes.length > 0) {
          const top = Math.min(...boxes.map((box) => box.top));
          const bottom = Math.max(...boxes.map((box) => box.bottom));
          setAnchor({
            top,
            left: widthRect?.left ?? rect.left,
            width: widthRect?.width ?? rect.width,
            height: bottom - top,
          });
          return;
        }
      }
      setAnchor({
        top: rect.top,
        left: widthRect?.left ?? rect.left,
        width: widthRect?.width ?? rect.width,
        height: rect.height,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    if (scenes) {
      for (const node of [
        ...document.querySelectorAll(TASKS_GUIDE_TARGET),
        ...document.querySelectorAll(WORKSPACE_GUIDE_TARGET),
      ]) {
        observer.observe(node);
      }
    }
    const widthTarget = document.querySelector(NEW_TASK_GUIDE_TARGET);
    if (widthTarget) observer.observe(widthTarget);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [targetSelector, workspace, scenes]);

  const markArt = () => {
    loadedCount.current += 1;
    if (loadedCount.current >= 2) setCardReady(true);
  };

  const cardLeft = anchor
    ? Math.min(
        anchor.left + anchor.width + SIDE_CARD_BORDER_GAP - SIDE_PANEL_LEFT,
        window.innerWidth - (SIDE_OUTER_WIDTH + 16),
      )
    : 280;
  const skipBelowHeight = skipConfirm ? 112 + SIDE_SKIP_TOP_GAP : 0;
  const hole = anchor
    ? { x: anchor.left - 8, y: anchor.top - 4, width: anchor.width + 18, height: anchor.height + 8 }
    : null;
  const arrowTop = scenes ? SIDE_SCENES_ARROW_TOP : SIDE_ARROW_TOP;
  const bodyHeight = scenes ? SIDE_SCENES_BODY_HEIGHT : SIDE_BODY_HEIGHT;
  const cardHeight = scenes ? SIDE_SCENES_CARD_HEIGHT : SIDE_CARD_HEIGHT;
  const cardTop = hole
    ? scenes
      ? sideGuideCardTopForHole({
          holeTop: hole.y,
          holeHeight: hole.height,
          arrowTop,
          arrowHeight: SIDE_ARROW_HEIGHT,
          cardHeight,
          extraBelow: skipBelowHeight,
          viewportHeight: window.innerHeight,
        })
      : Math.max(GUIDE_VIEWPORT_PAD, hole.y + SIDE_CARD_TOP_OFFSET)
    : 188;
  const guideCardHeight = cardHeight + skipBelowHeight;

  useEffect(() => {
    if (!anchor) return;
    void setDesktopGuideMinimumContentHeight(guideCardRequiredContentHeight(cardTop, guideCardHeight));
  }, [anchor, cardTop, guideCardHeight]);
  useEffect(() => () => {
    void setDesktopGuideMinimumContentHeight(null);
  }, []);
  const cardShellStyle = { width: SIDE_OUTER_WIDTH, height: cardHeight };
  const cardPanelStyle = { top: 0, left: SIDE_PANEL_LEFT, width: SIDE_CARD_WIDTH, height: cardHeight };

  return (
    <div className="fixed inset-0 z-[80]" style={WELCOME_FONT}>
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${window.innerWidth} ${window.innerHeight}`}
        aria-hidden
      >
        <defs>
          <mask id={`home-guide-${variant}-hole`}>
            <rect width="100%" height="100%" fill="white" />
            {hole ? <rect x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx="8" fill="black" /> : null}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="var(--mw-guide-backdrop)" mask={`url(#home-guide-${variant}-hole)`} />
        {hole ? (
          <rect
            x={hole.x + 1}
            y={hole.y + 1}
            width={hole.width - 2}
            height={hole.height - 2}
            rx="7"
            fill="none"
            stroke="#65B4FE"
            strokeWidth="3"
          />
        ) : null}
      </svg>
      <div
        className="absolute"
        style={{ ...cardShellStyle, left: cardLeft, top: cardTop, visibility: cardReady ? "visible" : "hidden" }}
      >
        <div
          className="absolute overflow-hidden rounded-[10px] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-guide-card-shadow)]"
          style={cardPanelStyle}
        >
          <div
            className="relative overflow-hidden rounded-t-[10px] bg-[var(--mw-guide-card-art)]"
            style={{ width: SIDE_ART_WIDTH, height: SIDE_ART_HEIGHT }}
          >
            <img
              src={HOME_GUIDE_TASK_FRAME_SRC}
              alt=""
              aria-hidden
              ref={frameRef}
              className="absolute inset-0 h-full w-full object-cover"
              draggable={false}
              onLoad={markArt}
              onError={markArt}
            />
            {/* 背景 frame 铺满；插画盒由四边 padding 定出，圆角按稿面。 */}
            <div
              className="absolute overflow-hidden"
              style={{
                left: SIDE_SHOT_LEFT,
                top: SIDE_SHOT_TOP,
                right: SIDE_SHOT_RIGHT,
                bottom: SIDE_SHOT_BOTTOM,
                borderRadius: SIDE_SHOT_RADIUS,
              }}
            >
              <img
                src={shotSrc}
                alt=""
                ref={shotRef}
                className="h-full w-full object-cover object-left-top"
                draggable={false}
                onLoad={markArt}
                onError={markArt}
              />
            </div>
          </div>
          <div
            className="flex flex-col gap-4 bg-[var(--mw-dialog-surface)] px-5 pt-[15px] pb-5"
            style={{ width: SIDE_CARD_WIDTH, height: bodyHeight }}
          >
            <div className="flex flex-col gap-2">
              <div className="flex h-8 items-center text-[18px] leading-[26px] font-medium text-[var(--mw-welcome-title)]">
                {title}
              </div>
              <p className="m-0 w-full text-[14px] leading-[22px] font-normal text-[var(--mw-gray-3)]">{body}</p>
            </div>
            <div className="flex h-6 items-center gap-6">
              <button
                type="button"
                onClick={onSkip}
                className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-[16px] leading-6 font-normal text-[var(--mw-gray-4)]"
              >
                {HOME_WELCOME_SKIP}
              </button>
              {onNext ? (
                <button
                  type="button"
                  onClick={onNext}
                  className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[16px] leading-6 font-normal text-[var(--mw-brand)]"
                >
                  {nextLabel}
                </button>
              ) : (
                <span className="shrink-0 text-[16px] leading-6 font-normal text-[var(--mw-brand)]">{nextLabel}</span>
              )}
            </div>
          </div>
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute z-10"
          style={{ left: SIDE_ARROW_LEFT, top: arrowTop }}
        >
          <GuideArrow fill={scenes ? SIDE_SCENES_ARROW_FILL : "#F1F7FD"} />
        </div>
      </div>

      {skipConfirm ? (
        <div
          className="absolute z-[81]"
          style={{
            left: cardLeft + SIDE_PANEL_LEFT + SIDE_SKIP_LEFT_INSET,
            top: cardTop + cardHeight + SIDE_SKIP_TOP_GAP,
            visibility: cardReady ? "visible" : "hidden",
          }}
        >
          <SkipConfirmPopover
            arrow="top"
            dontShowAgain={skipConfirm.dontShowAgain}
            onMuteChange={skipConfirm.onMuteChange}
            onContinue={skipConfirm.onContinue}
            onStart={skipConfirm.onStart}
          />
        </div>
      ) : null}
    </div>
  );
}

/** 第五步：高亮场景 Tab+快捷能力；说明卡在下方，三角朝上；跳过 / 下一步(5/6)。 */
function IntroGuideStep({
  onSkip,
  onNext,
  skipConfirm = null,
}: {
  onSkip: () => void;
  onNext: () => void;
  skipConfirm?: {
    dontShowAgain: boolean;
    onMuteChange: (next: boolean) => void;
    onContinue: () => void;
    onStart: () => void;
  } | null;
}) {
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [cardReady, setCardReady] = useState(false);
  const loadedCount = useRef(0);
  const frameRef = useRef<HTMLImageElement>(null);
  const shotRef = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const ready = [frameRef.current, shotRef.current].every(
      (image) => image !== null && image.complete && image.naturalWidth > 0,
    );
    if (ready) setCardReady(true);
  }, []);

  useLayoutEffect(() => {
    const target = document.querySelector(INTRO_GUIDE_TARGET);
    if (!target) {
      setAnchor(null);
      return;
    }
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      const rect = target.getBoundingClientRect();
      setViewportHeight(window.innerHeight);
      setViewportWidth(window.innerWidth);
      setAnchor({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const markArt = () => {
    loadedCount.current += 1;
    if (loadedCount.current >= 2) setCardReady(true);
  };

  const hole = anchor
    ? {
        x: anchor.left - INTRO_HOLE_LEFT,
        y: anchor.top - INTRO_HOLE_TOP,
        width: anchor.width + INTRO_HOLE_LEFT + INTRO_HOLE_RIGHT,
        height: anchor.height + INTRO_HOLE_TOP + INTRO_HOLE_BOTTOM,
      }
    : null;
  // 卡必须在高亮下方；短窗先拉窗，仍不够则等比例缩小步骤卡，禁止上推叠进高亮洞。
  const cardTop = hole
    ? Math.max(GUIDE_VIEWPORT_PAD, hole.y + hole.height + INTRO_HOLE_TO_ARROW_PAD)
    : 320;
  const availableBelow = Math.max(0, viewportHeight - cardTop - INTRO_CARD_BOTTOM_PAD);
  const cardScale = introGuideCardScale(availableBelow);
  const layoutWidth = INTRO_CARD_WIDTH * cardScale;
  const layoutHeight = INTRO_CARD_HEIGHT * cardScale;
  const cardLeft = hole
    ? Math.min(
        Math.max(GUIDE_VIEWPORT_PAD, hole.x + (hole.width - layoutWidth) / 2),
        viewportWidth - (layoutWidth + GUIDE_VIEWPORT_PAD),
      )
    : 516;
  // 三角在未缩放坐标系里定位，再随外壳一起 scale。
  const arrowLeft = hole
    ? Math.min(
        Math.max(0, (hole.x + hole.width / 2 - cardLeft) / cardScale - 11),
        INTRO_CARD_WIDTH - 22,
      )
    : 198;
  // 跳过确认在卡左侧，随卡缩放后的视觉位置对齐。
  const skipLeft = Math.max(
    GUIDE_VIEWPORT_PAD,
    cardLeft - SKIP_POPOVER_WIDTH - INTRO_SKIP_BESIDE_GAP,
  );
  const skipTop = cardTop + INTRO_SKIP_BESIDE_TOP * cardScale;

  const introHoleTop = hole?.y ?? null;
  const introHoleHeight = hole?.height ?? null;
  const introAnchorHeight = anchor?.height ?? null;
  useEffect(() => {
    if (!anchor || introHoleTop == null || introHoleHeight == null || introAnchorHeight == null) return;
    const fromBoxes = guideOverlayRequiredContentHeight(
      [
        { top: cardTop, height: layoutHeight },
        { top: introHoleTop, height: introHoleHeight },
        ...(skipConfirm ? [{ top: skipTop, height: 112 }] : []),
      ],
      INTRO_CARD_BOTTOM_PAD,
    );
    void setDesktopGuideMinimumContentHeight(
      Math.max(fromBoxes, introGuideRequiredContentHeight(introAnchorHeight)),
    );
  }, [anchor, cardTop, layoutHeight, introHoleTop, introHoleHeight, introAnchorHeight, skipConfirm, skipTop]);
  useEffect(() => () => {
    void setDesktopGuideMinimumContentHeight(null);
  }, []);

  return (
    <div className="fixed inset-0 z-[80]" style={WELCOME_FONT}>
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${viewportWidth} ${viewportHeight}`}
        aria-hidden
      >
        <defs>
          <mask id="home-guide-intro-hole">
            <rect width="100%" height="100%" fill="white" />
            {hole ? <rect x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx="8" fill="black" /> : null}
          </mask>
          <linearGradient id="home-guide-intro-ring" x1="0.004" y1="0.439" x2="0.996" y2="0.561" gradientUnits="objectBoundingBox">
            <stop offset="52%" stopColor="#65B4FE" />
            <stop offset="71%" stopColor="#43D9F3" />
            <stop offset="86%" stopColor="#DB8DFF" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="var(--mw-guide-backdrop)" mask="url(#home-guide-intro-hole)" />
        {hole ? (
          <rect
            x={hole.x + 1}
            y={hole.y + 1}
            width={hole.width - 2}
            height={hole.height - 2}
            rx="7"
            fill="none"
            stroke="url(#home-guide-intro-ring)"
            strokeWidth="3"
          />
        ) : null}
      </svg>
      <div
        className="absolute"
        style={{
          left: cardLeft,
          top: cardTop,
          width: layoutWidth,
          height: layoutHeight,
          visibility: cardReady ? "visible" : "hidden",
        }}
      >
        <div
          className="relative origin-top-left"
          style={{
            width: INTRO_CARD_WIDTH,
            height: INTRO_CARD_HEIGHT,
            transform: cardScale === 1 ? undefined : `scale(${cardScale})`,
          }}
        >
          <div className="absolute" style={{ top: INTRO_ARROW_NUDGE_Y, left: arrowLeft }}>
            <GuideArrowUp fill={INTRO_ARROW_FILL} />
          </div>
          <div
            className="absolute left-0 overflow-hidden rounded-[10px] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-guide-card-shadow)]"
            style={{ top: INTRO_ARROW_HEIGHT, width: INTRO_CARD_WIDTH, height: INTRO_CARD_BODY_HEIGHT }}
          >
            <div
              className="relative overflow-hidden rounded-t-[10px] bg-[var(--mw-guide-card-art)]"
              style={{ width: INTRO_CARD_WIDTH, height: INTRO_ART_HEIGHT }}
            >
              <img
                src={HOME_GUIDE_TASK_FRAME_SRC}
                alt=""
                aria-hidden
                ref={frameRef}
                className="absolute inset-0 h-full w-full object-cover"
                draggable={false}
                onLoad={markArt}
                onError={markArt}
              />
              <div
                className="absolute overflow-hidden"
                style={{
                  left: SIDE_SHOT_LEFT,
                  top: INTRO_SHOT_TOP,
                  right: INTRO_SHOT_RIGHT,
                  bottom: INTRO_SHOT_BOTTOM,
                  borderRadius: INTRO_SHOT_RADIUS,
                }}
              >
                <img
                  src={HOME_GUIDE_INTRO_SHOT_SRC}
                  alt=""
                  ref={shotRef}
                  className="h-full w-full object-cover object-left-top"
                  draggable={false}
                  onLoad={markArt}
                  onError={markArt}
                />
              </div>
            </div>
            {/* 文案区：上 padding 8 / 下 10；标题→描述 gap-1；描述→操作 gap-2。 */}
            <div
              className="flex flex-col gap-2 bg-[var(--mw-dialog-surface)] px-5 pt-2 pb-2.5"
              style={{ width: INTRO_CARD_WIDTH, height: INTRO_BODY_HEIGHT }}
            >
              <div className="flex flex-col gap-1">
                <div className="flex h-8 items-center text-[18px] leading-[26px] font-medium text-[var(--mw-welcome-title)]">
                  {HOME_GUIDE_INTRO_TITLE}
                </div>
                <p className="m-0 w-full text-[14px] leading-[22px] font-normal text-[var(--mw-gray-3)]">{HOME_GUIDE_INTRO_BODY}</p>
              </div>
              <div className="flex h-6 items-center gap-6">
                <button
                  type="button"
                  onClick={onSkip}
                  className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-[16px] leading-6 font-normal text-[var(--mw-gray-4)]"
                >
                  {HOME_WELCOME_SKIP}
                </button>
                <button
                  type="button"
                  onClick={onNext}
                  className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[16px] leading-6 font-normal text-[var(--mw-brand)]"
                >
                  {HOME_GUIDE_INTRO_NEXT}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {skipConfirm ? (
        <div
          className="absolute z-[81]"
          style={{
            left: skipLeft,
            top: skipTop,
            visibility: cardReady ? "visible" : "hidden",
          }}
        >
          <SkipConfirmPopover
            arrow="right"
            dontShowAgain={skipConfirm.dontShowAgain}
            onMuteChange={skipConfirm.onMuteChange}
            onContinue={skipConfirm.onContinue}
            onStart={skipConfirm.onStart}
          />
        </div>
      ) : null}
    </div>
  );
}

/** 第六步：说明卡在会话框上方，三角朝下。左侧「不再提示」默认勾选；点「我知道了」结束并选中会话框。 */
function ComposerGuideStep({
  onDone,
}: {
  onDone: (dontShowAgain: boolean) => void;
}) {
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(true);
  const shotRef = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const image = shotRef.current;
    if (image !== null && image.complete && image.naturalWidth > 0) setCardReady(true);
  }, []);

  useLayoutEffect(() => {
    const target = document.querySelector(COMPOSER_GUIDE_TARGET);
    if (!target) {
      setAnchor(null);
      return;
    }
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      const rect = target.getBoundingClientRect();
      setAnchor({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const markArt = () => setCardReady(true);

  const cardLeft = anchor
    ? Math.min(
        Math.max(16, anchor.left + COMPOSER_CARD_SHIFT_X),
        window.innerWidth - (COMPOSER_CARD_WIDTH + 16),
      )
    : 590;
  const cardTop = anchor
    ? Math.max(8, anchor.top - COMPOSER_CARD_SHIFT_Y + COMPOSER_CARD_NUDGE_Y)
    : 89 + COMPOSER_CARD_NUDGE_Y;
  const hole = anchor
    ? {
        x: anchor.left - COMPOSER_HOLE_LEFT,
        y: anchor.top - COMPOSER_HOLE_TOP,
        width: anchor.width + COMPOSER_HOLE_LEFT + COMPOSER_HOLE_RIGHT,
        height: anchor.height + COMPOSER_HOLE_TOP + COMPOSER_HOLE_BOTTOM,
      }
    : null;

  const composerHoleTop = hole?.y ?? null;
  const composerHoleHeight = hole?.height ?? null;
  const composerAnchorHeight = anchor?.height ?? null;
  useEffect(() => {
    if (!anchor || composerHoleTop == null || composerHoleHeight == null || composerAnchorHeight == null) return;
    const fromBoxes = guideOverlayRequiredContentHeight([
      { top: cardTop, height: COMPOSER_CARD_HEIGHT },
      { top: composerHoleTop, height: composerHoleHeight },
    ]);
    void setDesktopGuideMinimumContentHeight(
      Math.max(fromBoxes, composerGuideRequiredContentHeight(composerAnchorHeight)),
    );
  }, [anchor, cardTop, composerHoleTop, composerHoleHeight, composerAnchorHeight]);
  useEffect(() => () => {
    void setDesktopGuideMinimumContentHeight(null);
  }, []);

  return (
    <div className="fixed inset-0 z-[80]" style={WELCOME_FONT}>
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={`0 0 ${window.innerWidth} ${window.innerHeight}`}
        aria-hidden
      >
        <defs>
          <mask id="home-guide-composer-hole">
            <rect width="100%" height="100%" fill="white" />
            {hole ? <rect x={hole.x} y={hole.y} width={hole.width} height={hole.height} rx="8" fill="black" /> : null}
          </mask>
          <linearGradient id="home-guide-composer-ring" x1="0.004" y1="0.439" x2="0.996" y2="0.561" gradientUnits="objectBoundingBox">
            <stop offset="52%" stopColor="#65B4FE" />
            <stop offset="71%" stopColor="#43D9F3" />
            <stop offset="86%" stopColor="#DB8DFF" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="var(--mw-guide-backdrop)" mask="url(#home-guide-composer-hole)" />
        {hole ? (
          <rect
            x={hole.x + 1}
            y={hole.y + 1}
            width={hole.width - 2}
            height={hole.height - 2}
            rx="7"
            fill="none"
            stroke="url(#home-guide-composer-ring)"
            strokeWidth="3"
          />
        ) : null}
      </svg>
      <div
        className="absolute"
        style={{
          left: cardLeft,
          top: cardTop,
          width: COMPOSER_CARD_WIDTH,
          height: COMPOSER_CARD_HEIGHT,
          visibility: cardReady ? "visible" : "hidden",
        }}
      >
        <div
          className="absolute top-0 left-0 overflow-hidden rounded-[10px] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-guide-card-shadow)]"
          style={{ width: COMPOSER_CARD_WIDTH, height: COMPOSER_CARD_BODY_HEIGHT }}
        >
          {/* 插画铺满 559×192，无左右上下 padding（稿面 05-meet-each-other）。 */}
          <div
            className="relative overflow-hidden rounded-t-[10px]"
            style={{ width: COMPOSER_CARD_WIDTH, height: COMPOSER_ART_HEIGHT }}
          >
            <img
              src={HOME_GUIDE_COMPOSER_SHOT_SRC}
              alt=""
              ref={shotRef}
              className="absolute inset-0 h-full w-full object-cover object-left-top"
              draggable={false}
              onLoad={markArt}
              onError={markArt}
            />
          </div>
          <div
            className="bg-[var(--mw-dialog-surface)] px-5 pt-2.5"
            style={{ width: COMPOSER_CARD_WIDTH, height: COMPOSER_BODY_HEIGHT }}
          >
            <div className="flex h-8 items-center text-[18px] leading-[26px] font-medium text-[var(--mw-welcome-title)]">{HOME_GUIDE_COMPOSER_TITLE}</div>
            <p className="mt-2 w-full text-[14px] leading-[22px] font-normal text-[var(--mw-gray-3)]">{HOME_GUIDE_COMPOSER_BODY}</p>
            <div className="mt-4 flex h-[34px] items-center gap-6">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-1 py-px text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={dontShowAgain}
                  onChange={(event) => setDontShowAgain(event.target.checked)}
                />
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-[2px] border",
                    dontShowAgain ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]" : "border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)]",
                  )}
                >
                  {dontShowAgain ? <CheckedMark /> : null}
                </span>
                {HOME_WELCOME_SKIP_MUTE}
              </label>
              <button
                type="button"
                onClick={() => onDone(dontShowAgain)}
                className="flex h-[34px] w-[104px] shrink-0 cursor-pointer items-center justify-center rounded-[8px] border-0 bg-[var(--mw-brand)] text-[14px] leading-[22px] font-medium text-white"
              >
                {HOME_GUIDE_COMPOSER_DONE}
              </button>
            </div>
          </div>
        </div>
        {/* 稿面 flipV 朝下；left 383.5 对准会话框高亮中部。 */}
        <div
          className="absolute -scale-y-100"
          style={{ top: COMPOSER_ARROW_TOP, left: COMPOSER_ARROW_LEFT }}
        >
          <GuideArrowUp fill="var(--mw-dialog-surface)" />
        </div>
      </div>
    </div>
  );
}

function CheckedMark() {
  return (
    <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden className="shrink-0">
      <path
        d="M1 3.8 3.6 6.6 9 1.2"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * 首页新手指引 — 欢迎卡 299:51815（529×298），跳过确认悬浮窗 918:019454（342×112，贴在欢迎框右侧），
 * 第一步 299:51401（卡 416×432，跳过确认贴在卡下方），第二步 299:51681，第三步 299:51656。
 * 第四步「继续你的工作」→ 第五步「场景和能力直达」→ 第六步「开始对话」。
 * 第六步左侧「不再提示」默认勾选，点「我知道了」结束并选中会话框，不预填、不发送。
 * 欢迎框与前四步「跳过」先确认。「直接退出」退出并选中会话框。
 * 欢迎侧跳过确认与欢迎卡并排整体居中；第一步跳过确认在步骤卡下方；关闭确认后可继续当前步。
 */

/** 欢迎卡宽。 */
const WELCOME_CARD_WIDTH = 529;
/** 跳过确认悬浮窗宽。 */
const SKIP_POPOVER_WIDTH = 342;
/** 欢迎卡与跳过确认间距（稿面 1009−(457+529)=23）。 */
const SKIP_BESIDE_GAP = 23;
/** 跳过确认相对欢迎卡顶下移（稿面 484−308=176）。 */
const SKIP_BESIDE_TOP = 176;

/** MasterGo 918:019454 / 1116:011612 — 跳过确认悬浮窗内容（342×112）。 */
function SkipConfirmPopover({
  arrow,
  dontShowAgain,
  onMuteChange,
  onContinue,
  onStart,
  className,
}: {
  /** left：欢迎框右侧；right：第五步步骤卡左侧；top：侧栏步骤卡下方；none：居中无三角。 */
  arrow?: "left" | "right" | "top" | "none";
  dontShowAgain: boolean;
  onMuteChange: (next: boolean) => void;
  onContinue: () => void;
  onStart: () => void;
  className?: string;
}) {
  const arrowSide = arrow ?? "none";
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="home-welcome-skip-title"
      aria-describedby="home-welcome-skip-body"
      className={cn("relative h-[112px] w-[342px] font-[var(--mw-font-family-cn)] outline-none", className)}
    >
      {/* 三角叠在白卡之上，挡住接壤描边；只给朝外两边画边，避免旋转方块内侧露出黑线。 */}
      {arrowSide === "left" ? (
        <span
          aria-hidden
          className="pointer-events-none absolute z-10 top-[63.5px] -left-[4.5px] size-[9px] rotate-[-135deg] rounded-tr-[2px] border-t-[0.5px] border-r-[0.5px] border-b-0 border-l-0 border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)]"
        />
      ) : null}
      {arrowSide === "right" ? (
        <span
          aria-hidden
          className="pointer-events-none absolute z-10 top-[63.5px] -right-[4.5px] size-[9px] rotate-[45deg] rounded-tr-[2px] border-t-[0.5px] border-r-[0.5px] border-b-0 border-l-0 border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)]"
        />
      ) : null}
      {arrowSide === "top" ? (
        // 顶三角用 SVG：旋转方块在顶边右斜易透出卡顶 0.5px 描边/抗锯齿黑线；SVG 只描两条斜边。
        <svg
          aria-hidden
          className="pointer-events-none absolute z-10 left-[48px] top-[-6px] block overflow-visible"
          width="16"
          height="8"
          viewBox="0 0 16 8"
        >
          <path d="M1 8 L8 1 L15 8 Z" fill="var(--mw-dialog-surface)" />
          <path
            d="M1 8 L8 1 L15 8"
            fill="none"
            stroke="var(--mw-gray-6)"
            strokeWidth="0.5"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
      <div
        className={cn(
          "flex h-full w-full flex-col justify-center gap-2 rounded border-[0.5px] border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] px-4 py-3",
          "shadow-[0px_0px_12px_0px_rgba(0,0,0,0.12)]",
        )}
      >
        {/* 不用 DialogTitle/Description：第一步跳过确认挂在指引层，不在 Dialog 树内，用了会白屏。 */}
        <p
          id="home-welcome-skip-title"
          className="m-0 text-left text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)]"
        >
          {HOME_WELCOME_SKIP_TITLE}
        </p>
        <p
          id="home-welcome-skip-body"
          className="m-0 text-left text-[12px] leading-5 font-normal text-[var(--mw-gray-3)]"
        >
          {HOME_WELCOME_SKIP_BODY}
        </p>
        <div className="flex h-[30px] items-center gap-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 py-px text-[12px] leading-5 text-[var(--mw-gray-2)]">
            <input
              type="checkbox"
              className="sr-only"
              checked={dontShowAgain}
              onChange={(event) => onMuteChange(event.target.checked)}
            />
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center rounded-[2px] border",
                dontShowAgain
                  ? "border-[var(--mw-brand)] bg-[var(--mw-brand)]"
                  : "border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)]",
              )}
            >
              {dontShowAgain ? <CheckedMark /> : null}
            </span>
            {HOME_WELCOME_SKIP_MUTE}
          </label>
          <button
            type="button"
            onClick={onContinue}
            className="h-[30px] w-[93px] shrink-0 rounded border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] text-[14px] leading-[22px] text-[var(--mw-gray-2)]"
          >
            {HOME_WELCOME_SKIP_CONTINUE}
          </button>
          <button
            type="button"
            onClick={onStart}
            className="h-[30px] w-[88px] shrink-0 rounded bg-[var(--mw-brand)] text-[14px] leading-[22px] text-white"
          >
            {HOME_WELCOME_SKIP_START}
          </button>
        </div>
      </div>
    </div>
  );
}
export function HomeWelcomeDialog({
  guideChromeAllowed = false,
}: {
  /** 仅在确定会留在新建任务页时为 true；冷启动即将 restore 会话时必须为 false。 */
  guideChromeAllowed?: boolean;
}) {
  const [step, setStep] = useState<WelcomeStep>(() =>
    shouldShowHomeWelcome(window.localStorage, window.sessionStorage) ? "welcome" : "closed",
  );
  const [resume, setResume] = useState<GuideResume>("welcome");
  const [dontShowAgain, setDontShowAgain] = useState(true);
  // 折叠态：先加宽并展开菜单栏；欢迎框只在菜单栏已显示后再露，避免无侧栏时先闪欢迎框。
  const [sidebarExpandSettled, setSidebarExpandSettled] = useState(() => step === "closed");
  const [guideChromeReady, setGuideChromeReady] = useState(() => step === "closed");
  const stepRef = useRef(step);
  stepRef.current = step;
  const setHomeGuideActive = useUiStateStore((state) => state.setHomeGuideActive);
  const setSidebarOpen = useUiStateStore((state) => state.setSidebarOpen);
  const { open: sidebarVisible } = useSidebar();

  // 启动遮罩 / 非稳定新建任务页：绝不改窗宽、不展开侧栏。
  // 允许后只加宽一次并打开侧栏；欢迎框另等 sidebarVisible。
  const bootOverlayVisible = useBootOverlayVisible();
  const guideVisible = step !== "closed";
  useLayoutEffect(() => {
    if (!guideVisible) {
      homeGuideExpandPromise = null;
      setHomeGuideActive(false);
      setSidebarExpandSettled(true);
      setGuideChromeReady(true);
      return;
    }
    if (bootOverlayVisible || !guideChromeAllowed) {
      homeGuideExpandPromise = null;
      setHomeGuideActive(false);
      setSidebarExpandSettled(false);
      setGuideChromeReady(false);
      return;
    }

    let cancelled = false;
    setSidebarExpandSettled(false);
    setGuideChromeReady(false);

    if (!homeGuideExpandPromise) {
      homeGuideExpandPromise = (async () => {
        const { sidebarOpen } = useUiStateStore.getState();
        const visuallyDocked = sidebarOpen && window.innerWidth >= SIDEBAR_MIN_WIDTH;
        if (!visuallyDocked) {
          await prepareDesktopGuideFromCollapsedSidebar();
        } else {
          await setDesktopGuideSidebarWidthMinimum(true);
        }
        setSidebarOpen(true);
        setHomeGuideActive(true);
      })();
    }

    void homeGuideExpandPromise
      .then(() => {
        if (cancelled) return;
        setSidebarOpen(true);
        setHomeGuideActive(true);
        setSidebarExpandSettled(true);
      })
      .catch(() => {
        if (cancelled) return;
        homeGuideExpandPromise = null;
        setSidebarExpandSettled(false);
        setGuideChromeReady(false);
      });

    return () => {
      cancelled = true;
    };
  }, [bootOverlayVisible, guideChromeAllowed, guideVisible, setHomeGuideActive, setSidebarOpen]);

  // 菜单栏已展开（含过渡）后再亮欢迎框；没有菜单栏时欢迎框不出现。
  useEffect(() => {
    if (!guideVisible || !sidebarExpandSettled || !sidebarVisible) {
      setGuideChromeReady(false);
      return;
    }
    const handle = window.setTimeout(() => {
      setGuideChromeReady(true);
    }, SIDEBAR_REVEAL_MS);
    return () => window.clearTimeout(handle);
  }, [guideVisible, sidebarExpandSettled, sidebarVisible]);

  // 卸载时清 forceDock，避免闪过首页后进会话仍带着 homeGuideActive。
  useLayoutEffect(() => () => {
    setHomeGuideActive(false);
  }, [setHomeGuideActive]);

  useLayoutEffect(() => {
    if (step === "closed") return;
    void preloadGuideArt();
  }, [step]);

  const openSkipConfirm = () => {
    const current = stepRef.current;
    const back: GuideResume =
      current === "task"
      || current === "capability"
      || current === "workspace"
      || current === "scenes"
      || current === "intro"
      || current === "composer"
        ? current
        : "welcome";
    setResume(back);
    setDontShowAgain(true);
    stepRef.current = "skip";
    setStep("skip");
  };

  const continueGuide = () => {
    stepRef.current = resume;
    setStep(resume);
  };

  const startExperience = () => {
    void preloadGuideArt().then(() => {
      if (stepRef.current !== "welcome") return;
      stepRef.current = "task";
      setStep("task");
    });
  };

  const showCapability = () => {
    stepRef.current = "capability";
    setStep("capability");
  };

  const showWorkspace = () => {
    stepRef.current = "workspace";
    setStep("workspace");
  };

  const showScenes = () => {
    stepRef.current = "scenes";
    setStep("scenes");
  };

  const showIntro = () => {
    stepRef.current = "intro";
    setStep("intro");
  };

  const showComposer = () => {
    stepRef.current = "composer";
    setStep("composer");
  };

  const finishComposer = (mute: boolean) => {
    applyHomeWelcomeSkipChoice(window.localStorage, window.sessionStorage, mute);
    stepRef.current = "closed";
    setStep("closed");
    focusComposer();
  };

  const startDirectly = () => {
    applyHomeWelcomeSkipChoice(window.localStorage, window.sessionStorage, dontShowAgain);
    // 必须先写 stepRef：Dialog 关时会同步 onOpenChange(false)；若仍是 skip 会误走 continueGuide，遮罩残留。
    stepRef.current = "closed";
    setStep("closed");
    focusComposer();
  };

  // 硬门闩：菜单栏未显示时不渲染欢迎框（含加宽/展开过程中的中间帧）。
  if (guideVisible && (!guideChromeReady || !sidebarVisible)) return null;

  const guideCardStep: GuideCardStep | null =
    step === "capability" || step === "workspace" || step === "scenes"
      ? step
      : step === "skip" && (resume === "capability" || resume === "workspace" || resume === "scenes")
        ? resume
        : null;
  const showTaskStep = step === "task" || (step === "skip" && resume === "task");
  // 欢迎卡 / 非步骤卡跳过确认（卡下确认：task/capability/workspace/scenes/intro）才走 Dialog。
  const welcomeDialogMounted =
    step === "welcome"
    || (step === "skip"
      && resume !== "task"
      && resume !== "capability"
      && resume !== "workspace"
      && resume !== "scenes"
      && resume !== "intro");
  const dialogOpen = welcomeDialogMounted;
  const inlineSkipConfirm =
    step === "skip"
      ? {
          dontShowAgain,
          onMuteChange: setDontShowAgain,
          onContinue: continueGuide,
          onStart: startDirectly,
        }
      : null;

  return (
    <>
    {step === "intro" || (step === "skip" && resume === "intro") ? (
      <IntroGuideStep
        onSkip={openSkipConfirm}
        onNext={showComposer}
        skipConfirm={resume === "intro" ? inlineSkipConfirm : null}
      />
    ) : step === "composer" ? (
      <ComposerGuideStep onDone={finishComposer} />
    ) : showTaskStep ? (
      <HomeGuideTaskStep
        onSkip={openSkipConfirm}
        onNext={showCapability}
        skipConfirm={resume === "task" ? inlineSkipConfirm : null}
      />
    ) : guideCardStep ? (
      <NewTaskGuideStep
        key={guideCardStep}
        variant={guideCardStep}
        onSkip={openSkipConfirm}
        onNext={
          guideCardStep === "capability"
            ? showWorkspace
            : guideCardStep === "workspace"
              ? showScenes
              : showIntro
        }
        skipConfirm={inlineSkipConfirm}
      />
    ) : null}
    {welcomeDialogMounted ? (
    <Dialog
      open={dialogOpen}
      onOpenChange={(next) => {
        if (next) return;
        const current = stepRef.current;
        // 已主动关闭（直接退出）时忽略，防止关 Dialog 时把指引又拉回来。
        if (current === "closed") return;
        if (current === "skip") continueGuide();
        else if (current === "welcome") openSkipConfirm();
      }}
      disablePointerDismissal
    >
      <DialogPortal>
        <DialogOverlay className="bg-[var(--mw-dialog-overlay)]" />
        <DialogPrimitive.Popup
            className={cn(
              "fixed top-1/2 left-1/2 z-50 max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2",
              "border-0 bg-transparent p-0 shadow-none outline-none",
              step === "skip" && resume === "welcome"
                ? "flex items-start"
                : "flex items-center justify-center",
            )}
            style={
              step === "skip" && resume === "welcome"
                ? { ...WELCOME_FONT, gap: SKIP_BESIDE_GAP }
                : WELCOME_FONT
            }
          >
            {(step === "welcome" || (step === "skip" && resume === "welcome")) && (
              <div
                className={cn(
                  "relative h-[298px] shrink-0 overflow-hidden rounded-lg",
                  "bg-[linear-gradient(265deg,#FCFDFE_35%,#F9FCFE_80%)] shadow-[0px_4px_10px_0px_rgba(77,150,219,0.06)]",
                  "dark:bg-[var(--mw-dialog-surface)] dark:[background-image:none] dark:shadow-[var(--mw-account-dialog-shadow)]",
                )}
                style={{ width: WELCOME_CARD_WIDTH }}
              >
                <img
                  src={HOME_WELCOME_ART_SRC}
                  alt=""
                  aria-hidden
                  className="pointer-events-none absolute top-0 left-0 h-[277px] w-[529px] max-w-none object-cover object-bottom dark:mix-blend-multiply dark:opacity-80"
                  decoding="async"
                  draggable={false}
                />
                <div
                  aria-hidden
                  className="pointer-events-none absolute -top-[68px] -left-[164px] h-[151px] w-[253px] rounded-full bg-[rgba(253,249,234,0.5)] blur-[71px] dark:hidden"
                />
                <div className="absolute top-[45px] left-[30px] h-[31.52px] w-[32.61px]">
                  <WelcomeMark />
                </div>
                <DialogPrimitive.Title
                  className="absolute top-[108px] left-[30px] m-0 w-[375px] text-left text-[24px] leading-[32px] font-medium tracking-normal text-[var(--mw-welcome-title)]"
                  style={WELCOME_FONT}
                >
                  {HOME_WELCOME_TITLE}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description
                  className="absolute top-[156px] left-[30px] m-0 w-[375px] text-left text-[14px] leading-[22px] font-normal tracking-normal text-[var(--mw-welcome-title)]"
                  style={WELCOME_FONT}
                >
                  {HOME_WELCOME_BODY}
                </DialogPrimitive.Description>
                <button
                  type="button"
                  onClick={startExperience}
                  className="absolute top-[224px] left-[30px] flex h-[42px] w-[119px] cursor-pointer items-center gap-4 rounded-lg border-0 bg-[var(--mw-brand)] py-0 pr-[15px] pl-4 text-[14px] leading-[22px] font-medium text-white"
                  style={WELCOME_FONT}
                >
                  {HOME_WELCOME_START}
                  <StartArrow />
                </button>
                <button
                  type="button"
                  onClick={openSkipConfirm}
                  className="absolute top-[233px] left-[464px] h-6 w-[35px] cursor-pointer border-0 bg-transparent p-0 text-left text-[16px] leading-6 font-normal text-[var(--mw-gray-4)]"
                  style={WELCOME_FONT}
                >
                  {HOME_WELCOME_SKIP}
                </button>
              </div>
            )}
            {step === "skip" && resume !== "task" && resume !== "capability" && resume !== "workspace" && resume !== "scenes" ? (
              <div
                className="shrink-0"
                style={
                  resume === "welcome"
                    ? { marginTop: SKIP_BESIDE_TOP, width: SKIP_POPOVER_WIDTH }
                    : { width: SKIP_POPOVER_WIDTH }
                }
              >
                <SkipConfirmPopover
                  arrow={resume === "welcome" ? "left" : "none"}
                  dontShowAgain={dontShowAgain}
                  onMuteChange={setDontShowAgain}
                  onContinue={continueGuide}
                  onStart={startDirectly}
                />
              </div>
            ) : null}
          </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
    ) : null}
    </>
  );
}
