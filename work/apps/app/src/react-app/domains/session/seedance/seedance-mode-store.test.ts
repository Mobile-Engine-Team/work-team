import { beforeEach, describe, expect, it } from "bun:test";

import {
  DRAFT_SEEDANCE_PANEL_SCOPE,
  activateSeedanceMode,
  clearSeedanceMode,
  clearSeedancePanelParams,
  getSeedanceModeParams,
  getSeedancePanelParams,
  isSeedanceVideoModeActive,
  setSeedancePanelParams,
} from "./seedance-mode-store";
import { clearActiveLeadAgent } from "../../experts/expert-handoff";

/**
 * P1-4 回归封口：seedance 视频模式的进入/退出与面板参数作用域。
 * 前科：clearSeedanceMode / clearSeedancePanelParams 零调用方（模式泄漏，会话无法回到
 * 引擎发送）；面板参数模块级全局 last-set-wins（A 会话选择污染 B 会话）。
 */

const PARAMS = { ratio: "16:9", duration: 15, style: "动漫风格电影感", resolution: "720p" };

beforeEach(() => {
  for (const scope of ["ses_a", "ses_b", DRAFT_SEEDANCE_PANEL_SCOPE]) {
    clearSeedanceMode(scope);
    clearSeedancePanelParams(scope);
  }
});

describe("seedance 视频模式", () => {
  it("模式进入/退出往返", () => {
    activateSeedanceMode("ses_a", PARAMS);
    expect(isSeedanceVideoModeActive("ses_a")).toBe(true);
    expect(getSeedanceModeParams("ses_a")).toEqual(PARAMS);

    clearSeedanceMode("ses_a");
    expect(isSeedanceVideoModeActive("ses_a")).toBe(false);
    expect(getSeedanceModeParams("ses_a")).toBeNull();
  });

  it("面板参数按作用域隔离：A 会话的选择不污染 B 会话", () => {
    setSeedancePanelParams("ses_a", { ratio: "9:16" });
    setSeedancePanelParams("ses_b", { resolution: "1080p" });

    expect(getSeedancePanelParams("ses_a")).toEqual({ ratio: "9:16" });
    expect(getSeedancePanelParams("ses_b")).toEqual({ resolution: "1080p" });

    clearSeedancePanelParams("ses_a");
    expect(getSeedancePanelParams("ses_a")).toBeNull();
    expect(getSeedancePanelParams("ses_b")).toEqual({ resolution: "1080p" });
  });

  it("同一作用域内保留部分更新的合并语义", () => {
    setSeedancePanelParams("ses_a", { ratio: "16:9" });
    setSeedancePanelParams("ses_a", { duration: 20 });
    expect(getSeedancePanelParams("ses_a")).toEqual({ ratio: "16:9", duration: 20 });
  });
});

describe("clearActiveLeadAgent 联动清理", () => {
  it("会话作用域清除 lead → 该会话视频模式与面板参数一并清理，不影响其他会话", () => {
    activateSeedanceMode("ses_a", PARAMS);
    setSeedancePanelParams("ses_a", { ratio: "9:16" });
    setSeedancePanelParams("ses_b", { ratio: "1:1" });

    clearActiveLeadAgent("ws_1", "ses_a");

    expect(isSeedanceVideoModeActive("ses_a")).toBe(false);
    expect(getSeedancePanelParams("ses_a")).toBeNull();
    expect(getSeedancePanelParams("ses_b")).toEqual({ ratio: "1:1" });
  });

  it("草稿作用域清除 lead → 只清草稿面板参数，不动各会话的视频模式", () => {
    activateSeedanceMode("ses_a", PARAMS);
    setSeedancePanelParams(DRAFT_SEEDANCE_PANEL_SCOPE, { style: "写实" });

    clearActiveLeadAgent();

    expect(getSeedancePanelParams(DRAFT_SEEDANCE_PANEL_SCOPE)).toBeNull();
    expect(isSeedanceVideoModeActive("ses_a")).toBe(true);
  });
});
