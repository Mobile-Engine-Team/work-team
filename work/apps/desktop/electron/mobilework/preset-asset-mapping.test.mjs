import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  readPresetAssetMapping,
  resolveEnvAssetId,
  resolvePresetAssetMappingEnvironment,
} from "./preset-asset-mapping.mjs";

/** 建临时映射目录并写入 asset-mapping.<env>.json，返回目录路径。 */
async function withMappingDir(files, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-preset-asset-mapping-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      await writeFile(
        path.join(root, name),
        typeof content === "string" ? content : JSON.stringify(content),
      );
    }
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 建只含 build-info.json 的临时 resources 根，返回目录路径。 */
async function withBuildInfoRoot(buildEnv, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-build-info-"));
  try {
    await writeFile(path.join(root, "build-info.json"), JSON.stringify({ buildEnv }));
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("resolvePresetAssetMappingEnvironment", () => {
  it("显式 environment 优先且大小写归一", () => {
    assert.equal(resolvePresetAssetMappingEnvironment({ environment: "UAT" }), "uat");
    assert.equal(resolvePresetAssetMappingEnvironment({ environment: "prod" }), "prod");
  });

  it("非法显式值返回 null（不猜环境）", () => {
    assert.equal(resolvePresetAssetMappingEnvironment({ environment: "sit" }), null);
  });

  it("build-info.json 的 buildEnv 优先于环境变量", async () => {
    await withBuildInfoRoot("prod", async (root) => {
      const previous = process.env.MOBILEWORK_ENV;
      process.env.MOBILEWORK_ENV = "uat";
      try {
        assert.equal(
          resolvePresetAssetMappingEnvironment({ resourcesPath: root }),
          "prod",
        );
      } finally {
        if (previous === undefined) delete process.env.MOBILEWORK_ENV;
        else process.env.MOBILEWORK_ENV = previous;
      }
    });
  });

  it("无 build-info 时回落 MOBILEWORK_ENV，缺省 uat", async () => {
    const emptyRoot = await mkdtemp(path.join(os.tmpdir(), "mw-empty-"));
    try {
      const previous = process.env.MOBILEWORK_ENV;
      delete process.env.MOBILEWORK_ENV;
      try {
        assert.equal(
          resolvePresetAssetMappingEnvironment({ resourcesPath: emptyRoot, desktopRoot: emptyRoot }),
          "uat",
        );
        process.env.MOBILEWORK_ENV = "prod";
        assert.equal(
          resolvePresetAssetMappingEnvironment({ resourcesPath: emptyRoot, desktopRoot: emptyRoot }),
          "prod",
        );
      } finally {
        if (previous === undefined) delete process.env.MOBILEWORK_ENV;
        else process.env.MOBILEWORK_ENV = previous;
      }
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  });
});

describe("readPresetAssetMapping", () => {
  it("按环境挑文件读取平面映射", async () => {
    await withMappingDir(
      {
        "asset-mapping.uat.json": { "mindmap": "asset-uat-1" },
        "asset-mapping.prod.json": { "mindmap": "asset-prod-1" },
      },
      async (root) => {
        const uat = await readPresetAssetMapping({ environment: "uat", mappingDir: root });
        assert.deepEqual(uat, { environment: "uat", mapping: { mindmap: "asset-uat-1" } });
        const prod = await readPresetAssetMapping({ environment: "prod", mappingDir: root });
        assert.deepEqual(prod, { environment: "prod", mapping: { mindmap: "asset-prod-1" } });
      },
    );
  });

  it("缺当前环境文件 → 空映射（fail-open）", async () => {
    await withMappingDir(
      { "asset-mapping.prod.json": { "mindmap": "asset-prod-1" } },
      async (root) => {
        const uat = await readPresetAssetMapping({ environment: "uat", mappingDir: root });
        assert.deepEqual(uat, { environment: "uat", mapping: {} });
      },
    );
  });

  it("JSON 损坏 → 空映射且不抛错（fail-open）", async () => {
    await withMappingDir(
      { "asset-mapping.uat.json": "{ not json" },
      async (root) => {
        const result = await readPresetAssetMapping({ environment: "uat", mappingDir: root });
        assert.deepEqual(result.mapping, {});
      },
    );
  });

  it("非字符串/空值条目被剔除", async () => {
    await withMappingDir(
      {
        "asset-mapping.uat.json": {
          "ok": "asset-1",
          "empty-value": "  ",
          "number-value": 42,
          "": "asset-2",
        },
      },
      async (root) => {
        const { mapping } = await readPresetAssetMapping({ environment: "uat", mappingDir: root });
        assert.deepEqual(mapping, { ok: "asset-1" });
      },
    );
  });

  it("environment 为 null（build-info 损坏）→ 空映射", async () => {
    await withMappingDir(
      { "asset-mapping.uat.json": { "mindmap": "asset-uat-1" } },
      async (root) => {
        const result = await readPresetAssetMapping({ environment: "sit", mappingDir: root });
        assert.deepEqual(result, { environment: null, mapping: {} });
      },
    );
  });
});

describe("resolveEnvAssetId", () => {
  it("已登记 id 返回 assetId；未登记/空 id 返回 null", async () => {
    await withMappingDir(
      { "asset-mapping.uat.json": { "deepinspect": "TEST_0000001" } },
      async (root) => {
        const options = { environment: "uat", mappingDir: root };
        assert.equal(await resolveEnvAssetId("deepinspect", options), "TEST_0000001");
        assert.equal(await resolveEnvAssetId("unknown", options), null);
        assert.equal(await resolveEnvAssetId("", options), null);
        assert.equal(await resolveEnvAssetId(null, options), null);
      },
    );
  });

  it("映射缺失 → null（上层按无云端资源短路）", async () => {
    const emptyRoot = await mkdtemp(path.join(os.tmpdir(), "mw-empty-mapping-"));
    try {
      assert.equal(
        await resolveEnvAssetId("deepinspect", { environment: "uat", mappingDir: emptyRoot }),
        null,
      );
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  });
});
