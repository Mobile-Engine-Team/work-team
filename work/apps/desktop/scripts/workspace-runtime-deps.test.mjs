import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MATERIALIZED_WORKSPACE_PACKAGES,
  findMissingWorkspaceRuntimeDeps,
} from "./workspace-runtime-deps.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const readJson = (relative) => JSON.parse(readFileSync(path.join(repoRoot, relative), "utf8"));

describe("findMissingWorkspaceRuntimeDeps", () => {
  it("reports third-party deps of bundled workspace packages missing from desktop deps", () => {
    assert.deepEqual(
      findMissingWorkspaceRuntimeDeps({
        desktopDependencies: { zod: "^4" },
        packages: [
          {
            name: "@openwork/example",
            dependencies: { "@openwork/other": "workspace:*", "libsodium-wrappers": "^0.7.15", zod: "^4" },
          },
        ],
      }),
      [{ packageName: "@openwork/example", dependency: "libsodium-wrappers" }],
    );
  });

  it("ignores workspace: deps and passes when everything is declared", () => {
    assert.deepEqual(
      findMissingWorkspaceRuntimeDeps({
        desktopDependencies: { zod: "^4", "libsodium-wrappers": "^0.7.15" },
        packages: [{ name: "a", dependencies: { b: "workspace:*", zod: "^4", "libsodium-wrappers": "^0.7.15" } }],
      }),
      [],
    );
  });

  // 回归：真实仓库配置下，所有随包 workspace 包的第三方运行时依赖都已在 desktop 声明
  // （2026-10-09 mac 包因 libsodium-wrappers 未声明而「引擎未能启动」）。
  it("the real desktop package declares every runtime dep of the materialized workspace packages", () => {
    const desktop = readJson("apps/desktop/package.json");
    const packages = MATERIALIZED_WORKSPACE_PACKAGES.map(({ dir }) => readJson(`packages/${dir}/package.json`));
    for (const { scope, name } of MATERIALIZED_WORKSPACE_PACKAGES) {
      assert.ok(desktop.dependencies[`${scope}/${name}`], `${scope}/${name} must be a desktop dependency`);
    }
    assert.deepEqual(
      findMissingWorkspaceRuntimeDeps({ desktopDependencies: desktop.dependencies, packages }),
      [],
    );
  });

  // 回归：物化清单、desktop dependencies、electron-builder.yml 的 files 三处必须同时接。
  // 只接前两处时构建不会报错，安装包首启才会以 ERR_MODULE_NOT_FOUND 暴露。
  it("electron-builder files glob covers every materialized workspace package", () => {
    const builderConfig = readFileSync(path.join(repoRoot, "apps/desktop/electron-builder.yml"), "utf8");
    for (const { scope, name } of MATERIALIZED_WORKSPACE_PACKAGES) {
      assert.ok(
        builderConfig.includes(`node_modules/${scope}/${name}/**/*`),
        `electron-builder.yml files must include node_modules/${scope}/${name}/**/*`,
      );
    }
  });
});
