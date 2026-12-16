import { describe, expect, test } from "bun:test";

import en from "@/i18n/locales/en";
import zh from "@/i18n/locales/zh";
import {
  DONE_PROMPT_SNOOZE_MS,
  deriveForceDialogMode,
  deriveUpdateInstallHandoff,
  deriveUpdateReadyTitleKey,
  isDonePromptSuppressed,
  finishInstallHandoff,
  mapCheckResultToToast,
  readDonePromptSnooze,
  runManualUpdateCheck,
  snoozeDonePrompt,
  snoozeDonePromptIfVisible,
  useUpdatePromptUiStore,
} from "./auto-update-check";

describe("mapCheckResultToToast —— 手动检查终态 → 全局 toast", () => {
  test("无更新 / 版本不高于当前 → success「当前已是最新版本」", () => {
    expect(mapCheckResultToToast({ shouldUpdate: false, reason: "no-update" })).toEqual({
      kind: "success",
      messageKey: "mw_settings.software.update_latest",
    });
    expect(
      mapCheckResultToToast({ shouldUpdate: false, reason: "version-not-newer" })?.messageKey,
    ).toBe("mw_settings.software.update_latest");
  });

  test("名额已满(download-throttled) → warning 拥堵提示", () => {
    expect(mapCheckResultToToast({ shouldUpdate: false, reason: "download-throttled" })).toEqual({
      kind: "warning",
      messageKey: "mw_settings.software.update_throttled_toast",
    });
  });

  test("check 请求失败按网络类提示;身份解析/清单非法按更新失败提示", () => {
    expect(mapCheckResultToToast({ shouldUpdate: false, reason: "check-failed" })?.messageKey).toBe(
      "mw_settings.software.update_network_failed",
    );
    expect(
      mapCheckResultToToast({ shouldUpdate: false, reason: "identity-failed" })?.messageKey,
    ).toBe("mw_settings.software.update_failed");
    expect(
      mapCheckResultToToast({ shouldUpdate: false, reason: "invalid-manifest" })?.messageKey,
    ).toBe("mw_settings.software.update_failed");
  });

  test("downloadUrl 主机不在白名单 → 通用「更新失败」,不按网络类引导换网络", () => {
    for (const reason of ["download-host-not-allowed", "invalid-download-url"]) {
      expect(mapCheckResultToToast({ shouldUpdate: false, reason })).toEqual({
        kind: "error",
        messageKey: "mw_settings.software.update_failed",
      });
    }
  });

  test("探测不通(network-unreachable)→ error「请尝试切换其他网络」，与失败卡片同时出现", () => {
    expect(mapCheckResultToToast({ shouldUpdate: true, reason: "network-unreachable" })).toEqual({
      kind: "error",
      messageKey: "mw_settings.software.update_network_failed",
    });
  });

  test("shouldUpdate=true 的其余终态一律不弹(卡片/失败卡/完成提示由推送状态驱动)", () => {
    for (const reason of [
      "downloaded",
      "already-downloaded",
      "download-failed",
      "verify-failed",
      "rename-failed",
      "already-in-progress",
    ]) {
      expect(mapCheckResultToToast({ shouldUpdate: true, reason })).toBeNull();
    }
  });

  test("空结果/未知原因缺省不弹", () => {
    expect(mapCheckResultToToast({})).toBeNull();
    expect(mapCheckResultToToast({ shouldUpdate: false })).toBeNull();
  });

  test("强更发现(force-update-available)不弹 —— 由不可关闭弹窗呈现", () => {
    expect(mapCheckResultToToast({ shouldUpdate: false, reason: "force-update-available" })).toBeNull();
  });
});

describe("deriveForceDialogMode —— 强更弹窗四模式推导", () => {  test("idle 无错误 → available（发现新版本，等待用户点去更新）", () => {
    expect(deriveForceDialogMode({ state: "idle", hasError: false })).toBe("available");
  });

  test("checking/downloading/verifying → downloading（仅进度条）", () => {
    for (const state of ["checking", "downloading", "verifying"] as const) {
      expect(deriveForceDialogMode({ state, hasError: false })).toBe("downloading");
    }
  });

  test("state=failed，或 idle 带错误（如探测不通）→ failed（可断点续传重试）", () => {
    expect(deriveForceDialogMode({ state: "failed", hasError: true })).toBe("failed");
    expect(deriveForceDialogMode({ state: "idle", hasError: true })).toBe("failed");
  });

  test("downloaded → done（已唤起文件管理器，停留完成态）", () => {
    expect(deriveForceDialogMode({ state: "downloaded", hasError: false })).toBe("done");
  });
});

describe("useUpdatePromptUiStore —— 卡片显隐意图", () => {
  test("progressRevealed：置位表达关注，复位后下一轮自动检查恢复静默", () => {
    const { resetProgressRevealed, revealProgress } = useUpdatePromptUiStore.getState();
    resetProgressRevealed();
    expect(useUpdatePromptUiStore.getState().progressRevealed).toBe(false);
    revealProgress();
    expect(useUpdatePromptUiStore.getState().progressRevealed).toBe(true);
    resetProgressRevealed();
    expect(useUpdatePromptUiStore.getState().progressRevealed).toBe(false);
  });

  test("x 关卡片与关注标记互不影响，resetDownloadCard 只复位关闭意图", () => {
    const store = useUpdatePromptUiStore.getState();
    store.resetDownloadCard();
    store.resetProgressRevealed();
    store.dismissDownloadCard();
    store.revealProgress();
    expect(useUpdatePromptUiStore.getState().downloadCardDismissed).toBe(true);
    expect(useUpdatePromptUiStore.getState().progressRevealed).toBe(true);
    useUpdatePromptUiStore.getState().resetDownloadCard();
    expect(useUpdatePromptUiStore.getState().downloadCardDismissed).toBe(false);
    expect(useUpdatePromptUiStore.getState().progressRevealed).toBe(true);
  });

  test("snoozeClearStamp：手动检查清除免打扰的事件戳每次递增", () => {
    const before = useUpdatePromptUiStore.getState().snoozeClearStamp;
    useUpdatePromptUiStore.getState().bumpSnoozeClearStamp();
    useUpdatePromptUiStore.getState().bumpSnoozeClearStamp();
    expect(useUpdatePromptUiStore.getState().snoozeClearStamp).toBe(before + 2);
  });
});

describe("runManualUpdateCheck —— 已 downloaded 时的手动检查", () => {
  test("清除 24h 免打扰并递增 snoozeClearStamp，且照常再次调用检查接口（由主进程判定安装包已存在则跳过下载）", async () => {
    const storage = new Map<string, string>();
    let checkCalls = 0;
    const savedWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
      __MOBILEWORK_ELECTRON__: {
        autoUpdate: {
          getState: async () => ({ state: "downloaded" }),
          checkForUpdates: async () => {
            checkCalls += 1;
            return { shouldUpdate: true, reason: "already-downloaded" };
          },
        },
      },
    } as unknown as Window & typeof globalThis;
    try {
      snoozeDonePrompt("MW-V1.0.9");
      expect(readDonePromptSnooze()).not.toBeNull();
      const before = useUpdatePromptUiStore.getState().snoozeClearStamp;
      await runManualUpdateCheck();
      expect(readDonePromptSnooze()).toBeNull();
      expect(useUpdatePromptUiStore.getState().snoozeClearStamp).toBe(before + 1);
      expect(checkCalls).toBe(1);
    } finally {
      globalThis.window = savedWindow;
    }
  });
});

describe("isDonePromptSuppressed —— 完成提示 24h 免打扰", () => {
  const targetVersion = "MW-V1.0.9";

  test("无关闭记录 → 不抑制", () => {
    expect(isDonePromptSuppressed({ nowMs: Date.now(), snooze: null, targetVersion })).toBe(false);
  });

  test("关闭后 24h 内 → 抑制；恰好满 24h → 解除", () => {
    const at = 1_000_000;
    const within = isDonePromptSuppressed({
      nowMs: at + DONE_PROMPT_SNOOZE_MS - 1,
      snooze: { at, version: targetVersion },
      targetVersion,
    });
    const expired = isDonePromptSuppressed({
      nowMs: at + DONE_PROMPT_SNOOZE_MS,
      snooze: { at, version: targetVersion },
      targetVersion,
    });
    expect(within).toBe(true);
    expect(expired).toBe(false);
  });

  test("云端换了新目标版本 → 免打扰立即解除", () => {
    const at = Date.now();
    expect(
      isDonePromptSuppressed({
        nowMs: at + 60_000,
        snooze: { at, version: "MW-V1.0.8" },
        targetVersion,
      }),
    ).toBe(false);
  });

  test("版本字段缺失（一方为 null）按同版本处理，只看时间窗", () => {
    const at = Date.now();
    expect(
      isDonePromptSuppressed({ nowMs: at + 60_000, snooze: { at, version: null }, targetVersion }),
    ).toBe(true);
    expect(
      isDonePromptSuppressed({
        nowMs: at + 60_000,
        snooze: { at, version: targetVersion },
        targetVersion: null,
      }),
    ).toBe(true);
  });
});

describe("snoozeDonePromptIfVisible —— 退出客户端时对展示中的完成提示兜底记录免打扰", () => {
  const targetVersion = "MW-V1.0.9";

  test("提示正展示（downloaded 且未在免打扰中）→ 写记录", () => {
    const storage = new Map<string, string>();
    const savedWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    } as unknown as Window & typeof globalThis;
    try {
      snoozeDonePromptIfVisible({
        state: "downloaded",
        force: false,
        targetVersion,
        snooze: null,
        nowMs: Date.now(),
      });
      expect(readDonePromptSnooze()).toEqual({ at: expect.any(Number), version: targetVersion });
    } finally {
      globalThis.window = savedWindow;
    }
  });

  test("已免打扰（点过 × 关闭）→ 不写、不延长窗口", () => {
    const storage = new Map<string, string>();
    const savedWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    } as unknown as Window & typeof globalThis;
    try {
      const at = Date.now();
      snoozeDonePrompt(targetVersion);
      const before = readDonePromptSnooze();
      expect(before).not.toBeNull();
      expect(before?.at).toBe(at);
      snoozeDonePromptIfVisible({
        state: "downloaded",
        force: false,
        targetVersion,
        snooze: before,
        nowMs: at + 60_000,
      });
      expect(readDonePromptSnooze()?.at).toBe(at);
    } finally {
      globalThis.window = savedWindow;
    }
  });

  test("强更 / 非 downloaded 状态 → 不写记录", () => {
    const storage = new Map<string, string>();
    const savedWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
        removeItem: (key: string) => void storage.delete(key),
      },
    } as unknown as Window & typeof globalThis;
    try {
      snoozeDonePromptIfVisible({
        state: "downloaded",
        force: true,
        targetVersion,
        snooze: null,
        nowMs: Date.now(),
      });
      expect(readDonePromptSnooze()).toBeNull();
      snoozeDonePromptIfVisible({
        state: "idle",
        force: false,
        targetVersion,
        snooze: null,
        nowMs: Date.now(),
      });
      expect(readDonePromptSnooze()).toBeNull();
    } finally {
      globalThis.window = savedWindow;
    }
  });
});

describe("deriveUpdateInstallHandoff —— 交付安装包按钮的平台分叉", () => {
  test("Windows → 重启更新（登记退出后启动安装包）", () => {
    expect(deriveUpdateInstallHandoff("windows")).toEqual({
      kind: "launch-installer",
      labelKey: "mw_settings.software.restart_to_update",
    });
  });

  test("macOS / Linux → 打开安装包（打开所在文件夹）", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(deriveUpdateInstallHandoff(platform)).toEqual({
        kind: "reveal-installer",
        labelKey: "mw_settings.software.open_installer",
      });
    }
  });

  test("web 模式（平台未知）→ 按「打开安装包」处理", () => {
    expect(deriveUpdateInstallHandoff(null)).toEqual({
      kind: "reveal-installer",
      labelKey: "mw_settings.software.open_installer",
    });
  });
});

describe("deriveUpdateReadyTitleKey —— 升级就绪卡片标题的内测标注", () => {
  test("内测版发布（releaseType=1 经主进程归一出 view.betaOnly）→ 标题带（内测版）", () => {
    expect(deriveUpdateReadyTitleKey(true)).toBe("mw_settings.software.update_ready_title_beta");
  });

  test("普通发布 / 内测和普通（3）→ 通用标题，不标注内测版", () => {
    expect(deriveUpdateReadyTitleKey(false)).toBe("mw_settings.software.update_ready_title");
  });

  test("两条文案在 zh / en 都存在且逐字为验收口径（内测版不带「已」）", () => {
    expect(zh["mw_settings.software.update_ready_title"]).toBe("新版本更新就绪");
    expect(zh["mw_settings.software.update_ready_title_beta"]).toBe("新版本（内测版）更新就绪");
    expect(en["mw_settings.software.update_ready_title"]).toBe("New version ready to update");
    expect(en["mw_settings.software.update_ready_title_beta"]).toBe(
      "New version (beta) ready to update",
    );
  });

  test("强更弹窗标题仍走「发现新版本」（与卡片文案解耦）", () => {
    expect(zh["mw_settings.software.update_available_title"]).toBe("发现新版本");
  });
});

describe("更新目录与交接失败", () => {
  test("下载前目录不可信或写事务失败时提示更新失败", () => {
    for (const reason of ["download-root-untrusted", "transaction-write-failed"]) {
      expect(mapCheckResultToToast({ shouldUpdate: false, reason })).toEqual({
        kind: "error",
        messageKey: "mw_settings.software.update_failed",
      });
    }
  });

  test("交接失败时提示且不退出客户端", async () => {
    const calls: string[] = [];
    const actions = {
      quit: async () => calls.push("quit"),
      notifyFailed: () => calls.push("failed"),
    };
    await finishInstallHandoff(false, actions);
    expect(calls).toEqual(["failed"]);
    await finishInstallHandoff(true, actions);
    expect(calls).toEqual(["failed", "quit"]);
  });
});
