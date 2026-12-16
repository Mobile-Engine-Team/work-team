import { describe, expect, test } from "bun:test";

import {
  continueWithInstalledMobileWorkSkillCreator,
  createMobileWorkSkillCreatorPreparationRunner,
  prepareMobileWorkSkillCreator,
  resolveMobileWorkSkillCreatorWorkspace,
  restoreMobileWorkSkillCreator,
  type MobileWorkSkillCreatorPreparationDependencies,
  type MobileWorkSkillCreatorPreparationStage,
} from "../src/react-app/domains/experts/mobilework-skill-creator-preparation";

function dependencies(overrides: Partial<MobileWorkSkillCreatorPreparationDependencies> = {}) {
  const calls = {
    inspect: 0,
    install: [] as boolean[],
    reconcile: 0,
    stages: [] as MobileWorkSkillCreatorPreparationStage[],
  };
  const deps: MobileWorkSkillCreatorPreparationDependencies = {
    inspect: async () => {
      calls.inspect += 1;
      return { ok: true, id: "mobilework-skill-creator", installed: false, valid: false, aligned: false };
    },
    install: async (overwrite) => {
      calls.install.push(overwrite);
      return { ok: true, id: "mobilework-skill-creator", action: overwrite ? "replaced" : "installed" };
    },
    reconcile: async () => {
      calls.reconcile += 1;
    },
    ...overrides,
  };
  return {
    calls,
    deps,
    onStage: (stage: MobileWorkSkillCreatorPreparationStage) => calls.stages.push(stage),
  };
}

describe("MobileWork skill creator preparation", () => {
  test("requires a local workspace without resolving remote workers", async () => {
    let resolveCalls = 0;
    const resolveRoot = async () => {
      resolveCalls += 1;
      return "/workspace";
    };

    expect(
      await resolveMobileWorkSkillCreatorWorkspace("remote", "", resolveRoot),
    ).toEqual({ ok: false, reason: "remote" });
    expect(resolveCalls).toBe(0);
    expect(
      await resolveMobileWorkSkillCreatorWorkspace("local", "", async () => ""),
    ).toEqual({ ok: false, reason: "missing" });
    expect(
      await resolveMobileWorkSkillCreatorWorkspace("local", "/current", resolveRoot),
    ).toEqual({ ok: true, root: "/current" });
    expect(resolveCalls).toBe(0);
  });

  test("installs a missing package and reconciles before becoming ready", async () => {
    const fixture = dependencies();

    expect(await prepareMobileWorkSkillCreator(fixture.deps, fixture.onStage)).toEqual({ status: "ready" });
    expect(fixture.calls.install).toEqual([false]);
    expect(fixture.calls.reconcile).toBe(1);
    expect(fixture.calls.stages).toEqual(["checking", "installing", "registering"]);
  });

  test("does not prepare or stage a draft when enabling the disabled runtime skill is cancelled", async () => {
    const events: string[] = [];
    const fixture = dependencies({
      inspect: async () => {
        events.push("inspect");
        return {
          ok: true,
          id: "mobilework-skill-creator",
          installed: true,
          valid: true,
          aligned: true,
        };
      },
      reconcile: async () => {
        events.push("registry");
      },
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => false,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return false;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "cancelled" });
    expect(events).toEqual(["confirm"]);
    expect(fixture.calls.install).toEqual([]);
    expect(fixture.calls.stages).toEqual([]);
  });

  test("enables the disabled runtime skill before package preparation and handoff", async () => {
    const events: string[] = [];
    let enabled = false;
    const fixture = dependencies({
      inspect: async () => {
        events.push("inspect");
        return {
          ok: true,
          id: "mobilework-skill-creator",
          installed: true,
          valid: true,
          aligned: true,
        };
      },
      reconcile: async () => {
        events.push("registry");
      },
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => enabled,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
        enabled = true;
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "ready" });
    expect(events).toEqual([
      "confirm",
      "enable",
      "inspect",
      "registry",
      "inspect",
      "handoff",
    ]);
  });

  test("skips runtime confirmation and enable when the skill is already enabled", async () => {
    const events: string[] = [];
    const fixture = dependencies({
      inspect: async () => {
        events.push("inspect");
        return {
          ok: true,
          id: "mobilework-skill-creator",
          installed: true,
          valid: true,
          aligned: true,
        };
      },
      reconcile: async () => {
        events.push("registry");
      },
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => {
        events.push("confirm");
        return true;
      },
      enableRuntime: async () => {
        events.push("enable");
      },
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "ready" });
    expect(events).toEqual(["inspect", "registry", "inspect", "handoff"]);
  });

  test("blocks duplicate preparation and permits retry after an enable failure", async () => {
    let releaseEnable: (() => void) | undefined;
    let enableAttempts = 0;
    let enabled = false;
    const fixture = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: true,
      }),
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => enabled,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => {
        enableAttempts += 1;
        if (enableAttempts === 1) {
          await new Promise<void>((resolve) => {
            releaseEnable = resolve;
          });
          throw new Error("registry unavailable");
        }
        enabled = true;
      },
      completeHandoff: () => undefined,
    });

    const first = runner();
    expect(await runner()).toEqual({ status: "busy" });
    while (!releaseEnable) await Promise.resolve();
    releaseEnable?.();
    expect(await first).toEqual({
      status: "error",
      error: "registry unavailable",
    });
    expect(await runner()).toEqual({ status: "ready" });
  });

  test("uses an aligned installed package without copying it", async () => {
    const fixture = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: true,
      }),
    });

    expect(await prepareMobileWorkSkillCreator(fixture.deps, fixture.onStage)).toEqual({ status: "ready" });
    expect(fixture.calls.install).toEqual([]);
    expect(fixture.calls.stages).toEqual(["checking", "registering"]);
  });

  test("upgrades a valid older canonical package before reconciliation and handoff", async () => {
    const events: string[] = [];
    let aligned = false;
    const fixture = dependencies({
      inspect: async () => {
        events.push("inspect");
        return {
          ok: true,
          id: "mobilework-skill-creator",
          installed: true,
          valid: true,
          aligned,
        };
      },
      install: async (overwrite) => {
        events.push(`install:${overwrite}`);
        aligned = true;
        return { ok: true, id: "mobilework-skill-creator", action: "replaced" };
      },
      reconcile: async () => {
        events.push("registry");
      },
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "ready" });
    expect(events).toEqual(["inspect", "install:true", "registry", "inspect", "handoff"]);
    expect(fixture.calls.stages).toEqual(["checking", "installing", "registering"]);
  });

  test("does not reconcile or hand off when an older canonical package upgrade fails", async () => {
    let handoffs = 0;
    const fixture = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: false,
      }),
      install: async () => ({
        ok: false,
        id: "mobilework-skill-creator",
        errorCode: "io_error",
        error: "升级失败",
      }),
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
      completeHandoff: () => {
        handoffs += 1;
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "error", error: "升级失败" });
    expect(fixture.calls.reconcile).toBe(0);
    expect(handoffs).toBe(0);
    expect(fixture.calls.stages).toEqual(["checking", "installing"]);
  });

  test("does not hand off when the upgraded package is still unaligned on readback", async () => {
    let handoffs = 0;
    const fixture = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: false,
      }),
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
      completeHandoff: () => {
        handoffs += 1;
      },
    });

    expect(await runner(fixture.onStage)).toEqual({
      status: "error",
      error: "MobileWork 技能创建器准备后读回失败。",
    });
    expect(fixture.calls.install).toEqual([true]);
    expect(fixture.calls.reconcile).toBe(1);
    expect(handoffs).toBe(0);
  });

  test("keeps an invalid canonical package as a conflict without overwriting it", async () => {
    const invalid = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: false,
        aligned: false,
      }),
    });
    expect(await prepareMobileWorkSkillCreator(invalid.deps)).toEqual({
      status: "conflict",
      valid: false,
      legacy: false,
    });
    expect(invalid.calls.reconcile).toBe(0);
    expect(invalid.calls.install).toEqual([]);
  });

  test("offers migration for a modified legacy package and restores invalid legacy packages", async () => {
    const modified = dependencies({
      inspectMigration: async () => ({
        ok: true,
        state: "legacy-modified",
        canonical: { installed: false, valid: false, aligned: false },
        legacy: { installed: true, valid: true, aligned: false },
      }),
    });
    expect(await prepareMobileWorkSkillCreator(modified.deps)).toEqual({
      status: "conflict",
      valid: true,
      legacy: true,
    });

    const invalid = dependencies({
      inspectMigration: async () => ({
        ok: true,
        state: "legacy-invalid",
        canonical: { installed: false, valid: false, aligned: false },
        legacy: { installed: true, valid: false, aligned: false },
      }),
    });
    expect(await prepareMobileWorkSkillCreator(invalid.deps)).toEqual({
      status: "conflict",
      valid: false,
      legacy: true,
    });
  });

  test("migrates an aligned legacy package before registry reconciliation", async () => {
    const calls: string[] = [];
    const fixture = dependencies({
      inspectMigration: async () => ({
        ok: true,
        state: "legacy-aligned",
        canonical: { installed: false, valid: false, aligned: false },
        legacy: { installed: true, valid: true, aligned: true },
      }),
      migrateLegacy: async (mode) => {
        calls.push(mode);
        return { ok: true, id: "mobilework-skill-creator", action: "installed" };
      },
      reconcile: async () => {
        calls.push("reconcile");
      },
    });

    expect(await prepareMobileWorkSkillCreator(fixture.deps, fixture.onStage)).toEqual({ status: "ready" });
    expect(calls).toEqual(["bundled", "reconcile"]);
    expect(fixture.calls.stages).toEqual(["checking", "installing", "registering"]);
  });

  test("re-inspects race conflicts and continues when the installed copy is identical", async () => {
    let inspections = 0;
    const fixture = dependencies({
      inspect: async () => {
        inspections += 1;
        return inspections === 1
          ? { ok: true, id: "mobilework-skill-creator", installed: false, valid: false, aligned: false }
          : { ok: true, id: "mobilework-skill-creator", installed: true, valid: true, aligned: true };
      },
      install: async () => ({
        ok: false,
        errorCode: "skill_already_exists",
        id: "mobilework-skill-creator",
        error: "Skill already exists: mobilework-skill-creator",
      }),
    });

    expect(await prepareMobileWorkSkillCreator(fixture.deps)).toEqual({ status: "ready" });
    expect(inspections).toBe(2);
    expect(fixture.calls.reconcile).toBe(1);
  });

  test("upgrades an older canonical package discovered after an installation race", async () => {
    const events: string[] = [];
    let inspections = 0;
    let aligned = false;
    const fixture = dependencies({
      inspect: async () => {
        inspections += 1;
        events.push("inspect");
        return {
          ok: true,
          id: "mobilework-skill-creator",
          installed: inspections > 1,
          valid: inspections > 1,
          aligned,
        };
      },
      install: async (overwrite) => {
        events.push(`install:${overwrite}`);
        if (!overwrite) {
          return {
            ok: false,
            id: "mobilework-skill-creator",
            errorCode: "skill_already_exists",
            error: "Skill already exists: mobilework-skill-creator",
          };
        }
        aligned = true;
        return { ok: true, id: "mobilework-skill-creator", action: "replaced" };
      },
      reconcile: async () => {
        events.push("registry");
      },
    });
    const runner = createMobileWorkSkillCreatorPreparationRunner({
      ...fixture.deps,
      runtimeEnabled: async () => true,
      confirmRuntimeEnable: () => true,
      enableRuntime: async () => undefined,
      completeHandoff: () => {
        events.push("handoff");
      },
    });

    expect(await runner(fixture.onStage)).toEqual({ status: "ready" });
    expect(events).toEqual([
      "inspect",
      "install:false",
      "inspect",
      "install:true",
      "registry",
      "inspect",
      "handoff",
    ]);
    expect(fixture.calls.stages).toEqual(["checking", "installing", "installing", "registering"]);
  });

  test("does not become ready when install or registry reconciliation fails", async () => {
    const installFailure = dependencies({
      install: async () => ({
        ok: false,
        errorCode: "io_error",
        id: "mobilework-skill-creator",
        error: "安装失败",
      }),
    });
    expect(await prepareMobileWorkSkillCreator(installFailure.deps)).toEqual({
      status: "error",
      error: "安装失败",
    });
    expect(installFailure.calls.reconcile).toBe(0);

    const registryFailure = dependencies({
      reconcile: async () => {
        throw new Error("registry unavailable");
      },
    });
    expect(await prepareMobileWorkSkillCreator(registryFailure.deps)).toEqual({
      status: "error",
      error: "registry unavailable",
    });
  });

  test("restores with overwrite and reconciles an explicitly accepted existing version", async () => {
    const restored = dependencies();
    expect(await restoreMobileWorkSkillCreator(restored.deps, restored.onStage)).toEqual({ status: "ready" });
    expect(restored.calls.install).toEqual([true]);
    expect(restored.calls.stages).toEqual(["installing", "registering"]);

    const existing = dependencies({
      inspect: async () => ({
        ok: true,
        id: "mobilework-skill-creator",
        installed: true,
        valid: true,
        aligned: false,
      }),
    });
    expect(await continueWithInstalledMobileWorkSkillCreator(existing.deps, existing.onStage)).toEqual({ status: "ready" });
    expect(existing.calls.install).toEqual([]);
    expect(existing.calls.stages).toEqual(["checking", "registering"]);

    const migrated = dependencies({
      migrateLegacy: async (mode) => ({
        ok: true,
        id: "mobilework-skill-creator",
        action: mode === "existing" ? "installed" : "replaced",
      }),
    });
    expect(await continueWithInstalledMobileWorkSkillCreator(
      migrated.deps,
      migrated.onStage,
      { legacy: true },
    )).toEqual({ status: "ready" });
    expect(migrated.calls.stages).toEqual(["installing", "registering"]);
  });
});
