import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  curlDownloadArgs,
  downloadAndExtract,
  fileSha256,
  downloadWindowsX64Ripgrep,
  isUsableRipgrep,
  isVerifiedWindowsX64Ripgrep,
  WINDOWS_X64_RIPGREP_PREBUILT,
} from "./ripgrep-sidecar.mjs";

describe("ripgrep sidecar", () => {
  let root;
  let candidate;

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-ripgrep-test-"));
    candidate = join(root, "rg.exe");
    await writeFile(candidate, "deterministic ripgrep fixture", "utf8");
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("pins the official Windows x64 archive and executable hashes", () => {
    assert.equal(WINDOWS_X64_RIPGREP_PREBUILT.version, "15.1.0");
    assert.equal(
      WINDOWS_X64_RIPGREP_PREBUILT.archiveSha256,
      "124510b94b6baa3380d051fdf4650eaa80a302c876d611e9dba0b2e18d87493a",
    );
    assert.equal(
      WINDOWS_X64_RIPGREP_PREBUILT.executableSha256,
      "decdd4992f3f1b9a5ef9898f1b40ab16886d579d6516b4efd3d5eaa19364e408",
    );
  });

  it("requires a successful ripgrep version probe", () => {
    const calls = [];
    const spawn = (...args) => {
      calls.push(args);
      return { status: 0, stdout: "ripgrep 15.1.0 (rev af60c2de9d)\n" };
    };
    assert.equal(isUsableRipgrep(candidate, { spawn }), true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][1], ["--version"]);
    assert.equal(calls[0][2].timeout, 5_000);
    assert.equal(isUsableRipgrep(candidate, {
      spawn: () => ({ status: 1, stdout: "" }),
    }), false);
    assert.equal(isUsableRipgrep(join(root, "missing.exe"), { spawn }), false);
  });

  it("checks the executable digest before accepting a Windows x64 binary", () => {
    const executableSha256 = fileSha256(candidate);
    const spawn = () => ({ status: 0, stdout: "ripgrep 15.1.0\n" });
    assert.equal(isVerifiedWindowsX64Ripgrep(candidate, {
      spawn,
      spec: { ...WINDOWS_X64_RIPGREP_PREBUILT, executableSha256 },
    }), true);
    assert.equal(isVerifiedWindowsX64Ripgrep(candidate, {
      spawn,
      spec: { ...WINDOWS_X64_RIPGREP_PREBUILT, executableSha256: "00".repeat(32) },
    }), false);
  });

  it("adds --ssl-no-revoke on Windows curl downloads", () => {
    const args = curlDownloadArgs();
    assert.deepEqual(args.slice(0, 4), ["-fL", "--retry", "3", "--retry-delay"]);
    if (process.platform === "win32") {
      assert.ok(args.includes("--ssl-no-revoke"));
    } else {
      assert.ok(!args.includes("--ssl-no-revoke"));
    }
  });

  it("rejects an archive hash mismatch before extraction", () => {
    let extractionCalled = false;
    const spawn = (command, args) => {
      if (command === "curl") {
        const outputIndex = args.indexOf("-o") + 1;
        writeFileSync(args[outputIndex], "tampered archive", "utf8");
        return { status: 0 };
      }
      extractionCalled = true;
      return { status: 0 };
    };
    assert.equal(downloadAndExtract(
      "https://example.invalid/ripgrep.zip",
      join(root, "mismatched-archive"),
      { expectedArchiveSha256: "00".repeat(32), spawn },
    ), false);
    assert.equal(extractionCalled, false);
  });

  it("downloads and verifies the pinned official Windows x64 binary", {
    skip: process.platform !== "win32" || process.env.MOBILEWORK_RIPGREP_DOWNLOAD_TEST !== "1",
    timeout: 60_000,
  }, () => {
    const target = join(root, "official", "rg.exe");
    assert.equal(downloadWindowsX64Ripgrep(target), true);
    assert.equal(fileSha256(target), WINDOWS_X64_RIPGREP_PREBUILT.executableSha256);
    assert.equal(isUsableRipgrep(target), true);
  });
});
