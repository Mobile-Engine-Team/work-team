import assert from "node:assert/strict";
import { test } from "node:test";
import { selectSidecarVersionMetadata } from "./sidecar-version-metadata.mjs";

const server = { version: "2026.1.9-30", sha256: "in-process" };
test("SDK 构建只要求实际交付的服务端元数据", () => {
  assert.deepEqual(selectSidecarVersionMetadata({ "openwork-server": server }), { "openwork-server": server });
});
test("缺失服务端元数据必须报错", () => {
  assert.throws(() => selectSidecarVersionMetadata({}), /openwork-server/);
});
