import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  powershellUtf8WrapperDir,
  resolvePowershellUtf8WrapperPath,
} from "./powershell-utf8-wrapper.mjs";

test("resolvePowershellUtf8WrapperPath returns null off Windows", () => {
  assert.equal(
    resolvePowershellUtf8WrapperPath({ platform: "darwin", resourceRoots: ["/tmp"] }),
    null,
  );
});

test("resolvePowershellUtf8WrapperPath finds resourceRoots layout", () => {
  const root = mkdtempSync(join(tmpdir(), "mw-ps-wrap-"));
  const dir = join(root, "shell-wrappers", "win32", "x64");
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, "powershell.exe");
  writeFileSync(exe, "stub");
  const resolved = resolvePowershellUtf8WrapperPath({
    platform: "win32",
    arch: "x64",
    resourceRoots: [root],
    env: {},
  });
  assert.equal(resolved, exe);
  assert.equal(powershellUtf8WrapperDir(resolved), dir);
});
