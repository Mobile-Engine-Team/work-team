import { describe, expect, test } from "bun:test";

import {
  createConfirmedExpertManagerInstallationRunner,
  createExpertManagerPreparationRunner,
  prepareExpertManagerForSession,
  runExpertManagerInstallation,
  stageExpertManagerDraft,
  type ExpertManagerIntent,
} from "../src/react-app/domains/experts/expert-manager-preparation";

describe("expert manager preparation", () => {
  test("maps create and edit intents to their pending drafts", () => {
    const drafts: string[] = [];
    const stage = (kind: "expert" | "team", options?: { action: "edit"; id: string }) => {
      drafts.push(`${kind}:${options?.action ?? "create"}:${options?.id ?? ""}`);
    };

    stageExpertManagerDraft({ kind: "expert", action: "create" }, stage);
    stageExpertManagerDraft({ kind: "team", action: "create" }, stage);
    stageExpertManagerDraft({ kind: "expert", action: "edit", id: "expert-1" }, stage);
    stageExpertManagerDraft({ kind: "team", action: "edit", id: "team-1" }, stage);

    expect(drafts).toEqual([
      "expert:create:",
      "team:create:",
      "expert:edit:expert-1",
      "team:edit:team-1",
    ]);
  });

  test("completes all four entry intents only after prepare and readback", async () => {
    const events: string[] = [];
    const intents: ExpertManagerIntent[] = [
      { kind: "expert", action: "create" },
      { kind: "team", action: "create" },
      { kind: "expert", action: "edit", id: "expert-1" },
      { kind: "team", action: "edit", id: "team-1" },
    ];
    const runner = createExpertManagerPreparationRunner({
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: true, healthy: true };
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "replaced" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: (intent) => events.push(`handoff:${intent.kind}:${intent.action}`),
    });

    for (const intent of intents) expect(await runner(intent)).toEqual({ ok: true });
    expect(events).toEqual(intents.flatMap((intent) => [
      "inspect",
      "ensure",
      "registry",
      "inspect",
      `handoff:${intent.kind}:${intent.action}`,
    ]));
  });

  test("blocks duplicate clicks and supports retry after failure without staging a draft", async () => {
    let releaseFirst: (() => void) | undefined;
    let attempts = 0;
    let ready = false;
    const staged: ExpertManagerIntent[] = [];
    const runner = createExpertManagerPreparationRunner({
      inspect: async () => ({
        ok: true,
        installed: ready,
        healthy: ready,
      }),
      confirmInstall: () => true,
      ensure: async () => {
        attempts += 1;
        if (attempts === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return { ok: false, errorCode: "copy-failed", error: "技能目录复制失败，请检查目录权限。" };
        }
        ready = true;
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => undefined,
      completeHandoff: (intent) => staged.push(intent),
    });
    const intent: ExpertManagerIntent = { kind: "expert", action: "create" };

    const first = runner(intent);
    await Promise.resolve();
    expect(await runner(intent)).toEqual({
      ok: false,
      busy: true,
      error: "专家管理组件正在准备中。",
      errorCode: "unknown",
      stage: "checking",
    });
    releaseFirst?.();
    expect(await first).toEqual({
      ok: false,
      error: "技能目录复制失败，请检查目录权限。",
      errorCode: "copy-failed",
      stage: "copying",
    });
    expect(staged).toEqual([]);
    expect(await runner(intent)).toEqual({ ok: true });
    expect(staged).toEqual([intent]);
  });

  test("confirmed installation blocks duplicate clicks and completes the original intent", async () => {
    let releaseEnsure: (() => void) | undefined;
    const events: string[] = [];
    const intent: ExpertManagerIntent = { kind: "team", action: "edit", id: "team-1" };
    const runner = createConfirmedExpertManagerInstallationRunner({
      inspect: async () => ({ ok: true, installed: false, healthy: false }),
      ensure: async () => {
        await new Promise<void>((resolve) => {
          releaseEnsure = resolve;
        });
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: (completedIntent) => {
        events.push(`handoff:${completedIntent.kind}:${completedIntent.action}`);
      },
    });

    const first = runner(intent);
    await Promise.resolve();
    expect(await runner(intent)).toEqual({
      ok: false,
      busy: true,
      error: "专家管理组件正在准备中。",
      errorCode: "unknown",
      stage: "checking",
    });
    releaseEnsure?.();
    expect(await first).toEqual({ ok: true });
    expect(events).toEqual(["registry", "handoff:team:edit"]);
  });

  test("preserves inspection recovery details without copying the package", async () => {
    expect(await runExpertManagerInstallation({
      inspect: async () => ({
        ok: false,
        installed: false,
        healthy: false,
        errorCode: "package-missing",
        error: "安装包缺失",
        recoveryPath: "/tmp/recovery",
      }),
      ensure: async () => ({ ok: true, action: "installed" }),
      reconcileRegistry: async () => undefined,
    })).toEqual({
      ok: false,
      error: "安装包缺失",
      errorCode: "package-missing",
      stage: "checking",
      recoveryPath: "/tmp/recovery",
    });
  });

  test("fails closed for invalid entry inspection and missing runtime enablers", async () => {
    const intent: ExpertManagerIntent = { kind: "expert", action: "create" };
    const invalidInspection = createExpertManagerPreparationRunner({
      inspect: async () => ({
        ok: false,
        installed: false,
        healthy: false,
        errorCode: "copy-failed",
        error: "检查失败",
        recoveryPath: "/tmp/recovery",
      }),
      ensure: async () => ({ ok: true, action: "unchanged" }),
      reconcileRegistry: async () => undefined,
      completeHandoff: () => undefined,
    });
    expect(await invalidInspection(intent)).toEqual({
      ok: false,
      error: "检查失败",
      errorCode: "copy-failed",
      stage: "checking",
      recoveryPath: "/tmp/recovery",
    });

    const missingInstallerEnable = createExpertManagerPreparationRunner({
      inspect: async () => ({ ok: true, installed: false, healthy: false }),
      confirmInstall: () => true,
      runtimeEnabled: async () => false,
      ensure: async () => ({ ok: true, action: "installed" }),
      reconcileRegistry: async () => undefined,
      completeHandoff: () => undefined,
    });
    expect(await missingInstallerEnable(intent)).toEqual({
      ok: false,
      error: "无法启用专家管理器。",
      errorCode: "runtime-disabled",
      stage: "registering",
    });

    const missingExistingEnable = createExpertManagerPreparationRunner({
      inspect: async () => ({ ok: true, installed: true, healthy: true }),
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => true,
      ensure: async () => ({ ok: true, action: "unchanged" }),
      reconcileRegistry: async () => undefined,
      completeHandoff: () => undefined,
    });
    expect(await missingExistingEnable(intent)).toEqual({
      ok: false,
      error: "无法启用专家管理器。",
      errorCode: "runtime-disabled",
      stage: "registering",
    });
  });

  test("fails closed when runtime or package readback does not become effective", async () => {
    const intent: ExpertManagerIntent = { kind: "expert", action: "create" };
    const runtimeReadbackFailure = createExpertManagerPreparationRunner({
      inspect: async () => ({ ok: true, installed: true, healthy: true }),
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
      ensure: async () => ({ ok: true, action: "unchanged" }),
      reconcileRegistry: async () => undefined,
      completeHandoff: () => undefined,
    });
    expect(await runtimeReadbackFailure(intent)).toEqual({
      ok: false,
      error: "专家管理器启用后读回失败。",
      errorCode: "runtime-disabled",
      stage: "registering",
    });

    let inspections = 0;
    const packageReadbackFailure = createExpertManagerPreparationRunner({
      inspect: async () => {
        inspections += 1;
        if (inspections === 1) {
          return { ok: true, installed: true, healthy: true };
        }
        // 刻意不给 errorCode：inspect 的返回类型（InspectExpertManagerSkillResult）
        // 只允许 IPC 层那几个码，"registry-failed" 是 preparation 层的兜底码，
        // 由实现的 `verification.errorCode ?? "registry-failed"` 产生。原先 mock
        // 直接塞了它，类型上不可能，也让断言测的是前半分支而非兜底路径。
        return {
          ok: true,
          installed: false,
          healthy: false,
          error: "注册表尚未生效",
          recoveryPath: "/tmp/recovery",
        };
      },
      ensure: async () => ({ ok: true, action: "unchanged" }),
      reconcileRegistry: async () => undefined,
      completeHandoff: () => undefined,
    });
    expect(await packageReadbackFailure(intent)).toEqual({
      ok: false,
      error: "注册表尚未生效",
      errorCode: "registry-failed",
      stage: "registering",
      recoveryPath: "/tmp/recovery",
    });
  });

  test("confirms a missing manager once and enables it only after installation", async () => {
    const events: string[] = [];
    let enabled = false;
    let installed = false;
    const runner = createExpertManagerPreparationRunner({
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed, healthy: installed };
      },
      confirmInstall: () => {
        events.push("confirm-install");
        return true;
      },
      runtimeEnabled: async () => enabled,
      enableRuntime: async () => {
        events.push("enable");
        enabled = true;
      },
      ensure: async () => {
        events.push("ensure");
        installed = true;
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner({ kind: "expert", action: "create" })).toEqual({ ok: true });
    expect(events).toEqual([
      "inspect",
      "confirm-install",
      "ensure",
      "enable",
      "registry",
      "inspect",
      "handoff",
    ]);
  });

  test("declining entry installation leaves runtime and package untouched", async () => {
    const events: string[] = [];
    const runner = createExpertManagerPreparationRunner({
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: false, healthy: false };
      },
      confirmInstall: () => {
        events.push("confirm-install");
        return false;
      },
      runtimeEnabled: async () => {
        events.push("runtime");
        return false;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner({ kind: "team", action: "create" })).toEqual({
      ok: false,
      cancelled: true,
      error: "已取消安装专家管理器。",
      errorCode: "installation-cancelled",
      stage: "checking",
    });
    expect(events).toEqual(["inspect", "confirm-install"]);
  });

  test("does not stage a draft when enabling the disabled runtime skill is cancelled", async () => {
    const events: string[] = [];
    const runner = createExpertManagerPreparationRunner({
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return false;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: true, healthy: true };
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "unchanged" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner({ kind: "expert", action: "create" })).toEqual({
      ok: false,
      cancelled: true,
      error: "专家管理器保持停用。",
      errorCode: "runtime-disabled",
      stage: "checking",
    });
    expect(events).toEqual(["inspect", "confirm"]);
  });

  test("enables a disabled runtime skill before installation and original intent", async () => {
    const events: string[] = [];
    let enabled = false;
    const runner = createExpertManagerPreparationRunner({
      runtimeEnabled: async () => enabled,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
        enabled = true;
      },
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: true, healthy: true };
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "unchanged" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner({ kind: "team", action: "create" })).toEqual({ ok: true });
    expect(events).toEqual([
      "inspect",
      "confirm",
      "enable",
      "ensure",
      "registry",
      "inspect",
      "handoff",
    ]);
  });

  test("reports real installation stages and identifies registry failures", async () => {
    const stages: string[] = [];
    const result = await runExpertManagerInstallation({
      inspect: async () => ({ ok: true, installed: false, healthy: false }),
      ensure: async () => ({ ok: true, action: "installed" }),
      reconcileRegistry: async () => {
        throw new Error("registry unavailable");
      },
    }, (stage) => stages.push(stage));

    expect(stages).toEqual(["checking", "copying", "registering"]);
    expect(result).toEqual({
      ok: false,
      error: "registry unavailable",
      errorCode: "registry-failed",
      stage: "registering",
    });
  });

  test("session preparation stops before registry and reload when ensure fails", async () => {
    let reconciled = false;
    let reloaded = false;
    await expect(prepareExpertManagerForSession({
      ensure: async () => ({ ok: false, errorCode: "package-missing", error: "安装包缺失" }),
      reconcileRegistry: async () => {
        reconciled = true;
      },
      reloadEngine: async () => {
        reloaded = true;
      },
    })).rejects.toThrow("安装包缺失");
    expect(reconciled).toBe(false);
    expect(reloaded).toBe(false);
  });

  test("legacy session preparation cancels before ensure and reload when runtime enable is declined", async () => {
    const events: string[] = [];
    expect(await prepareExpertManagerForSession({
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return false;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "unchanged" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      reloadEngine: async () => {
        events.push("reload");
      },
    })).toBe(false);
    expect(events).toEqual(["confirm"]);
  });

  test("legacy pending draft asks once before installing and enabling a missing manager", async () => {
    const events: string[] = [];
    expect(await prepareExpertManagerForSession({
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: false, healthy: false };
      },
      confirmInstall: () => {
        events.push("confirm-install");
        return true;
      },
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => {
        events.push("confirm-runtime");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      reloadEngine: async () => {
        events.push("reload");
      },
    })).toBe(true);
    expect(events).toEqual([
      "inspect",
      "confirm-install",
      "ensure",
      "enable",
      "registry",
      "reload",
    ]);
  });

  test("legacy pending draft cancellation leaves the missing manager untouched", async () => {
    const events: string[] = [];
    expect(await prepareExpertManagerForSession({
      inspect: async () => {
        events.push("inspect");
        return { ok: true, installed: false, healthy: false };
      },
      confirmInstall: () => {
        events.push("confirm-install");
        return false;
      },
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "installed" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      reloadEngine: async () => {
        events.push("reload");
      },
    })).toBe(false);
    expect(events).toEqual(["inspect", "confirm-install"]);
  });
  test("healthy session preparation can skip an unnecessary engine reload", async () => {
    const events: string[] = [];
    expect(await prepareExpertManagerForSession({
      inspect: async () => ({ ok: true, installed: true, healthy: true }),
      ensure: async () => {
        events.push("ensure");
        return { ok: true, action: "unchanged" };
      },
      reconcileRegistry: async () => {
        events.push("registry");
      },
      shouldReload: (result) => {
        events.push(`check:${result.action}`);
        return false;
      },
      reloadEngine: async () => {
        events.push("reload");
      },
    })).toBe(true);
    expect(events).toEqual(["ensure", "registry", "check:unchanged"]);
  });
});
