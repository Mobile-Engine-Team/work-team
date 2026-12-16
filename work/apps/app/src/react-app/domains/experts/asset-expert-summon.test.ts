import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { PresetAssetInstallationIdentity } from "../auth/mobilework-client";
import { resolveMobileWorkExtensionError } from "../shared/errors/mobilework-error";
import {
  prepareAssetExpertSummon,
  type AssetExpertSummonDependencies,
} from "./asset-expert-summon";
import { UNKNOWN_ASSET_PACKAGE_VERSION } from "./install-from-asset-package";

for (const kind of ["expert", "team"] as const) {
  test(`reuses a verified ${kind} installation without a second download`, async () => {
    const assetId = `${kind}-asset`;
    const packageVersion = "2.1.0";
    const primaryAgentId = `${kind}-primary`;
    let installed = false;
    let downloadCount = 0;
    const progress: string[] = [];

    const dependencies = {
      inspect: async () => ({ ok: true, installed, ...(installed ? { primaryAgentId } : {}) }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async (_workspaceRoot: string, agentId: string) => {
        expect(agentId).toBe(primaryAgentId);
        return { deferred: false };
      },
      finalize: async () => {
        installed = true;
        return { ok: true, installed: true, primaryAgentId };
      },
    };

    const first = await prepareAssetExpertSummon({
      assetId,
      packageVersion,
      workspaceRoot: "/workspace/a",
      onProgress: (value) => progress.push(value.label),
    }, dependencies);
    const second = await prepareAssetExpertSummon({
      assetId,
      packageVersion,
      workspaceRoot: "/workspace/a",
      onProgress: (value) => progress.push(value.label),
    }, dependencies);

    expect(first).toEqual({ primaryAgentId, reused: false });
    expect(second).toEqual({ primaryAgentId, reused: true });
    expect(downloadCount).toBe(1);
    expect(progress).toEqual(["正在下载安装包…"]);
  });
}

describe("asset expert installation scope", () => {
  test("preserves an unregistered workspace error for the summon UI", async () => {
    const dependencies: AssetExpertSummonDependencies = {
      inspect: async () => ({
        ok: false,
        installed: false,
        errorId: "expertWorkspaceInvalid",
        code: "MW205015902",
        causeCode: "invalid-workspace",
        errorCode: "invalid-workspace",
        error: "只能读取 MobileWork 已登记的本地工作空间",
      }),
      install: async () => ({ primaryAgentId: "unreachable-primary" }),
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => ({ ok: true, installed: true }),
    };

    const failure = await prepareAssetExpertSummon({
      assetId: "unregistered-workspace-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/unregistered",
    }, dependencies).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      errorId: "expertWorkspaceInvalid",
      code: "MW205015902",
      causeCode: "invalid-workspace",
      errorCode: "invalid-workspace",
    });
    expect(resolveMobileWorkExtensionError(failure)).toMatchObject({
      id: "expertWorkspaceInvalid",
      code: "MW205015902",
    });
  });

  test("preserves a structured workspace error from runtime verification", async () => {
    const runtimeFailure = Object.assign(new Error("Workspace not found"), {
      code: "MW100012011",
      causeCode: "workspace_not_found",
    });
    const dependencies: AssetExpertSummonDependencies = {
      inspect: async () => ({
        ok: true,
        installed: true,
        primaryAgentId: "installed-primary",
      }),
      install: async () => ({ primaryAgentId: "unreachable-primary" }),
      verifyRuntime: async () => {
        throw runtimeFailure;
      },
      finalize: async () => ({ ok: true, installed: true }),
    };

    const failure = await prepareAssetExpertSummon({
      assetId: "runtime-unregistered-workspace-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/unregistered",
    }, dependencies).catch((error: unknown) => error);

    expect(failure).toBe(runtimeFailure);
    expect(resolveMobileWorkExtensionError(failure)).toMatchObject({
      id: "expertWorkspaceInvalid",
      code: "MW205015902",
    });
  });

  test("does not download when installation inspection itself fails", async () => {
    let downloadCount = 0;
    const dependencies = {
      inspect: async () => ({
        ok: false,
        installed: false,
        error: "installation catalog readback failed",
      }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId: "unreachable-primary" };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => ({ ok: true, installed: true }),
    };

    await expect(prepareAssetExpertSummon({
      assetId: "unreachable-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies)).rejects.toThrow("installation catalog readback failed");

    expect(downloadCount).toBe(0);
  });

  test("reuses an installation across workspaces (unified store is global)", async () => {
    // 统一存储是用户级目录：装过一次，任何工作区 inspect 都命中，只补 verifyRuntime。
    let installed = false;
    let downloadCount = 0;
    let finalizeCount = 0;
    const primaryAgentId = "workspace-primary";

    const dependencies = {
      inspect: async () => ({
        ok: true,
        installed,
        ...(installed ? { primaryAgentId } : {}),
      }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => {
        finalizeCount += 1;
        installed = true;
        return { ok: true, installed: true, primaryAgentId };
      },
    };

    await prepareAssetExpertSummon({
      assetId: "workspace-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies);
    const second = await prepareAssetExpertSummon({
      assetId: "workspace-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/b",
    }, dependencies);

    expect(second).toEqual({ primaryAgentId, reused: true });
    expect(downloadCount).toBe(1);
    expect(finalizeCount).toBe(1);
  });

  test("installs again when the asset version changes", async () => {
    const installedVersions = new Set<string>();
    let downloadCount = 0;
    const primaryAgentId = "version-primary";

    const dependencies = {
      inspect: async (_workspaceRoot: string, _assetId: string, packageVersion: string) => ({
        ok: true,
        installed: installedVersions.has(packageVersion),
        ...(installedVersions.has(packageVersion) ? { primaryAgentId } : {}),
      }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async (_workspaceRoot: string, installation: PresetAssetInstallationIdentity) => {
        installedVersions.add(installation.packageVersion);
        return { ok: true, installed: true, primaryAgentId };
      },
    };

    await prepareAssetExpertSummon({
      assetId: "version-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies);
    await prepareAssetExpertSummon({
      assetId: "version-asset",
      packageVersion: "2.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies);

    expect(downloadCount).toBe(2);
  });

  test("installs again when the index says installed but runtime readback is incomplete", async () => {
    const primaryAgentId = "runtime-primary";
    let downloadCount = 0;
    let verifyCount = 0;
    let finalizeCount = 0;
    const progress: string[] = [];
    const dependencies = {
      inspect: async () => ({ ok: true, installed: true, primaryAgentId }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async () => {
        verifyCount += 1;
        if (verifyCount === 1) throw new Error("primary Agent missing from runtime");
        return { deferred: false };
      },
      finalize: async () => {
        finalizeCount += 1;
        return { ok: true, installed: true, primaryAgentId };
      },
    };

    const result = await prepareAssetExpertSummon({
      assetId: "runtime-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
      onProgress: (value) => progress.push(value.label),
    }, dependencies);

    expect(result).toEqual({ primaryAgentId, reused: false });
    expect(downloadCount).toBe(1);
    expect(verifyCount).toBe(2);
    expect(finalizeCount).toBe(1);
    expect(progress).toEqual(["正在下载安装包…"]);
  });

  test("does not create reusable state when finalization fails", async () => {
    let downloadCount = 0;
    const primaryAgentId = "failed-primary";
    const dependencies = {
      inspect: async () => ({ ok: true, installed: false }),
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => ({ ok: false, installed: false, error: "catalog finalize failed" }),
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(prepareAssetExpertSummon({
        assetId: "failed-asset",
        packageVersion: "1.0.0",
        workspaceRoot: "/workspace/a",
      }, dependencies)).rejects.toThrow("catalog finalize failed");
    }

    expect(downloadCount).toBe(2);
  });

  test("preserves structured finalization errors with the current fallback copy", async () => {
    const dependencies: AssetExpertSummonDependencies = {
      inspect: async () => ({ ok: true, installed: false }),
      install: async () => ({ primaryAgentId: "finalize-primary" }),
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => ({
        ok: false,
        installed: false,
        errorId: "expertManagerFailed",
        code: "MW105050913",
        causeCode: "registry-failed",
        errorCode: "registry-failed",
      }),
    };

    const failure = await prepareAssetExpertSummon({
      assetId: "finalize-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: "专家安装索引校验失败。",
      errorId: "expertManagerFailed",
      code: "MW105050913",
      causeCode: "registry-failed",
      errorCode: "registry-failed",
    });
  });

  test("passes the asset name through as the slug fallback hint", async () => {
    let seenAssetName: string | undefined;
    const dependencies = {
      inspect: async () => ({ ok: true, installed: false }),
      install: async (
        _assetId: string,
        _workspaceRoot: string,
        _packageVersion: string,
        _onProgress?: unknown,
        options?: { assetName?: string },
      ) => {
        seenAssetName = options?.assetName;
        return { primaryAgentId: "hint-primary" };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async () => ({ ok: true, installed: true, primaryAgentId: "hint-primary" }),
    };

    await prepareAssetExpertSummon({
      assetId: "hint-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
      assetName: "合同审查专家",
    }, dependencies);

    expect(seenAssetName).toBe("合同审查专家");
  });

  test("normalizes a missing catalog version to the sentinel so installs stay reusable", async () => {
    const installedVersions = new Set<string>();
    const inspectedVersions: string[] = [];
    let downloadCount = 0;
    const primaryAgentId = "unversioned-primary";

    const dependencies = {
      inspect: async (_workspaceRoot: string, _assetId: string, packageVersion: string) => {
        inspectedVersions.push(packageVersion);
        return {
          ok: true,
          installed: installedVersions.has(packageVersion),
          ...(installedVersions.has(packageVersion) ? { primaryAgentId } : {}),
        };
      },
      install: async () => {
        downloadCount += 1;
        return { primaryAgentId };
      },
      verifyRuntime: async () => ({ deferred: false }),
      finalize: async (_workspaceRoot: string, installation: PresetAssetInstallationIdentity) => {
        installedVersions.add(installation.packageVersion);
        return { ok: true, installed: true, primaryAgentId };
      },
    };

    const first = await prepareAssetExpertSummon({
      assetId: "unversioned-asset",
      packageVersion: "",
      workspaceRoot: "/workspace/a",
    }, dependencies);
    const second = await prepareAssetExpertSummon({
      assetId: "unversioned-asset",
      packageVersion: "",
      workspaceRoot: "/workspace/a",
    }, dependencies);

    expect(first).toEqual({ primaryAgentId, reused: false });
    expect(second).toEqual({ primaryAgentId, reused: true });
    expect(inspectedVersions).toEqual([UNKNOWN_ASSET_PACKAGE_VERSION, UNKNOWN_ASSET_PACKAGE_VERSION]);
    expect(downloadCount).toBe(1);

    // 资产后续出现真实版本：按 version-mismatch 重装，平滑过渡。
    await prepareAssetExpertSummon({
      assetId: "unversioned-asset",
      packageVersion: "1.0.0",
      workspaceRoot: "/workspace/a",
    }, dependencies);
    expect(downloadCount).toBe(2);
  });
});

describe("asset summon failure presentation", () => {
  const tabsExpertsSource = readFileSync(
    new URL("./tabs-experts.tsx", import.meta.url),
    "utf8",
  );

  // 展示层只允许输出注册表文案：原始 message 经 withDiagnosticMetadata 已脱敏，
  // 直接拼进 toast 会把 Provider 字符串/本地路径带给用户（guidelines §3 SSOT）。
  test("routes every summon failure through the error registry", () => {
    const start = tabsExpertsSource.indexOf("function showAssetSummonFailure");
    const block = tabsExpertsSource.slice(start, tabsExpertsSource.indexOf("\n}", start));

    expect(start).toBeGreaterThan(-1);
    expect(block).toContain('resolveMobileWorkExtensionError(failure, "expertManagerFailed")');
    expect(block).toContain("formatMobileWorkErrorTitle(presentation)");
    expect(block).not.toMatch(/failure\s+instanceof\s+Error\s*\?\s*failure\.message/);
    expect(block).not.toContain("${message}");
  });
});
