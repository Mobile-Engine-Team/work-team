import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parseSofficeVersion, resolveSofficeBinAsync } from "./soffice-resolution.mjs";

const VERSION = "LibreOffice 25.8.7.3 30742500f2d3eb4366ac312fa33d3dcabdb3eba5";

function makeComponentsRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "soffice-resolution-"));
  mkdirSync(path.join(root, "libreoffice", "program"), { recursive: true });
  writeFileSync(path.join(root, "libreoffice", "program", "soffice"), "");
  return root;
}

test("解压未完成时先等 waitForExtraction 再探测", async () => {
  const componentsRoot = makeComponentsRoot();
  const events = [];
  let waited = false;
  try {
    const result = await resolveSofficeBinAsync({
      platform: "linux",
      componentsRoot,
      env: { PATH: "" },
      waitForExtraction: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        waited = true;
        events.push("extraction-done");
      },
      probe: (bin) => {
        events.push(`probe:${bin}`);
        assert.equal(waited, true, "probe 必须发生在解压完成之后");
        return VERSION;
      },
      logger: () => {},
    });

    assert.equal(result.source, "bundled");
    assert.equal(result.version, "25.8.7.3");
    assert.deepEqual(events.map((event) => event.startsWith("probe:") ? "probe" : event), [
      "extraction-done",
      "probe",
    ]);
  } finally {
    rmSync(componentsRoot, { recursive: true, force: true });
  }
});

test("随包可用时 source=bundled 并打一条带版本的日志", async () => {
  const componentsRoot = makeComponentsRoot();
  const lines = [];
  try {
    const result = await resolveSofficeBinAsync({
      platform: "linux",
      componentsRoot,
      env: { PATH: "" },
      probe: () => VERSION,
      logger: (line) => lines.push(line),
    });

    const expectedBin = path.join(componentsRoot, "libreoffice", "program", "soffice");
    assert.deepEqual(result, { bin: expectedBin, source: "bundled", version: "25.8.7.3" });
    assert.deepEqual(lines, [
      `[runtime] soffice resolved: ${expectedBin} source=bundled version=25.8.7.3`,
    ]);
  } finally {
    rmSync(componentsRoot, { recursive: true, force: true });
  }
});

test("随包跑不起来时回落系统路径", async () => {
  const componentsRoot = makeComponentsRoot();
  const bundledBin = path.join(componentsRoot, "libreoffice", "program", "soffice");
  try {
    const result = await resolveSofficeBinAsync({
      platform: "linux",
      componentsRoot,
      env: { PATH: "" },
      exists: (candidate) => candidate === bundledBin || candidate === "/usr/bin/soffice",
      probe: (bin) => (bin === "/usr/bin/soffice" ? "LibreOffice 6.1.5 1" : null),
      logger: () => {},
    });

    assert.deepEqual(result, { bin: "/usr/bin/soffice", source: "system", version: "6.1.5" });
  } finally {
    rmSync(componentsRoot, { recursive: true, force: true });
  }
});

test("随包与系统都没有时 source=none 并给出原因", async () => {
  const componentsRoot = makeComponentsRoot();
  const lines = [];
  try {
    const result = await resolveSofficeBinAsync({
      platform: "linux",
      componentsRoot,
      env: { PATH: "" },
      exists: () => false,
      probe: () => null,
      logger: (line) => lines.push(line),
    });

    assert.deepEqual(result, { bin: null, source: "none", version: null });
    assert.equal(lines.length, 1);
    // 缺失时给一句人话，来源/版本/原因仍带在后面（客服与排查都要用）。
    assert.match(lines[0], /^\[runtime\] LibreOffice 未安装（source=none version=unknown reason=/);
  } finally {
    rmSync(componentsRoot, { recursive: true, force: true });
  }
});

test("parseSofficeVersion 取首行的版本号", () => {
  assert.equal(parseSofficeVersion(VERSION), "25.8.7.3");
  assert.equal(parseSofficeVersion("LibreOffice 6.1.5 1"), "6.1.5");
  assert.equal(parseSofficeVersion(""), null);
});
