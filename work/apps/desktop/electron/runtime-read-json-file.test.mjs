import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { readJsonFile } from "./runtime.mjs";

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mobilework-readjson-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function captureWarn() {
  const messages = [];
  const original = console.warn;
  console.warn = (...args) => messages.push(args.map(String).join(" "));
  return {
    messages,
    restore() {
      console.warn = original;
    },
  };
}

describe("readJsonFile (B3: missing vs corrupt)", () => {
  it("missing file falls back silently", async () => {
    await withTempDir(async (dir) => {
      const cap = captureWarn();
      try {
        const value = await readJsonFile(path.join(dir, "nope.json"), { fallback: true });
        assert.deepEqual(value, { fallback: true });
        assert.deepEqual(cap.messages, []);
      } finally {
        cap.restore();
      }
    });
  });

  it("corrupt JSON warns and falls back", async () => {
    await withTempDir(async (dir) => {
      const target = path.join(dir, "corrupt.json");
      await writeFile(target, "{ not json", "utf8");
      const cap = captureWarn();
      try {
        const value = await readJsonFile(target, { fallback: true });
        assert.deepEqual(value, { fallback: true });
        assert.equal(cap.messages.length, 1);
        assert.ok(cap.messages[0].includes("corrupt"), cap.messages[0]);
        assert.ok(cap.messages[0].includes(target), cap.messages[0]);
      } finally {
        cap.restore();
      }
    });
  });

  it("valid JSON parses without warning", async () => {
    await withTempDir(async (dir) => {
      const target = path.join(dir, "ok.json");
      await writeFile(target, '{"a": 1}', "utf8");
      const cap = captureWarn();
      try {
        const value = await readJsonFile(target, null);
        assert.deepEqual(value, { a: 1 });
        assert.deepEqual(cap.messages, []);
      } finally {
        cap.restore();
      }
    });
  });
});
