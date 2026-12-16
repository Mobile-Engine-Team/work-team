// electron-builder `afterAllArtifactBuild` hook — rewrite hard links inside every
// generated .deb as independent file copies.
//
// Why: electron-builder dedups byte-identical files (icons, app resources) into
// HARD LINKS in the .deb's data.tar. `dpkg` recreates those links on install, which
// fails with "error creating hard link './usr/share/icons/hicolor/256x256/apps/
// mobilework.png': Invalid cross-device link" whenever the linked paths land on
// different filesystems/subvolumes — e.g. /opt vs /usr, or a btrfs setup where
// /usr/share is a separate subvolume (CachyOS and others by default). Hard links
// can't span devices; symlinks/copies can. See electron-builder#5721, janhq/jan#3692.
//
// This runs only on Linux (where dpkg-deb exists), is fail-soft (a missing dpkg-deb
// or any error just logs and leaves the .deb untouched), and breaks the links by
// giving each hard-linked file its own inode before repacking — so the install no
// longer needs to recreate any cross-device hard link.

const { execFileSync } = require("node:child_process");
const { mkdtempSync, statSync, readFileSync, writeFileSync, unlinkSync, rmSync, readdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

/** Give every hard-linked (st_nlink > 1) regular file under `dir` its own inode. */
function dereferenceHardLinks(dir) {
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(p);
        continue;
      }
      if (!ent.isFile()) continue; // leave symlinks / special files alone
      const st = statSync(p);
      if (st.nlink > 1) {
        const buf = readFileSync(p);
        unlinkSync(p); // detach this name from the hard-link group
        writeFileSync(p, buf, { mode: st.mode & 0o777 }); // fresh, independent inode
        count += 1;
      }
    }
  }
  return count;
}

/** 去掉 CRLF 里的 CR（只在 LF 前面丢，二进制内容也不会被误改）。 */
function crlfToLf(buf) {
  const out = Buffer.allocUnsafe(buf.length);
  let written = 0;
  for (let index = 0; index < buf.length; index += 1) {
    if (buf[index] === 0x0d && buf[index + 1] === 0x0a) continue;
    out[written] = buf[index];
    written += 1;
  }
  return out.subarray(0, written);
}

/**
 * 控制脚本必须是 LF：fpm 自带的 postrm 模板整篇是 CRLF，装出来的首行是 `#!/bin/bash\r`，
 * dpkg 找不到解释器就报「无法执行 post-removal 脚本：没有那个文件或目录」。
 * 只在重装/升级时暴露——全新安装不跑旧 postrm，所以首装能过、覆盖安装直接失败并把包留在
 * `iHR`（reinstreq）。模板在 fpm 里，仓库的 check-lf 查不到，只能在这里按字节归一。
 * 返回被改写的文件名，供日志与断言核对。
 */
function normalizeControlLineEndings(controlDir) {
  const normalized = [];
  for (const name of readdirSync(controlDir).sort()) {
    const file = join(controlDir, name);
    const info = statSync(file);
    if (!info.isFile()) continue;
    const buf = readFileSync(file);
    const fixed = crlfToLf(buf);
    if (fixed.length === buf.length) continue;
    writeFileSync(file, fixed, { mode: info.mode & 0o777 });
    normalized.push(name);
  }
  return normalized;
}

/** 复查：解出来的控制脚本里不能再有 CRLF，否则宁可让这一轮构建失败。 */
function assertControlLineEndings(deb) {
  const check = mkdtempSync(join(tmpdir(), "mw-deb-ctl-"));
  try {
    execFileSync("dpkg-deb", ["-e", deb, check], { stdio: "ignore" });
    for (const name of readdirSync(check)) {
      const buf = readFileSync(join(check, name));
      if (crlfToLf(buf).length !== buf.length) {
        throw new Error(`control script still has CRLF after repack: ${name}`);
      }
    }
  } finally {
    rmSync(check, { recursive: true, force: true });
  }
}

module.exports = async function afterAllArtifactBuild(buildResult) {
  if (process.platform !== "linux") return [];
  const debs = (buildResult.artifactPaths || []).filter((p) => p.endsWith(".deb"));
  if (debs.length === 0) return [];

  let hasDpkg = false;
  try {
    execFileSync("dpkg-deb", ["--version"], { stdio: "ignore" });
    hasDpkg = true;
  } catch {
    console.warn("[deb-dereference] dpkg-deb not found — skipping .deb hard-link dereference");
    return [];
  }
  if (!hasDpkg) return [];

  for (const deb of debs) {
    let work;
    let repacked = false;
    try {
      work = mkdtempSync(join(tmpdir(), "mw-deb-"));
      // -R extracts control + data into `work` (control files under work/DEBIAN),
      // preserving hard links as hard links on the extraction filesystem.
      execFileSync("dpkg-deb", ["-R", deb, work], { stdio: "inherit" });
      const broken = dereferenceHardLinks(work);
      const normalized = normalizeControlLineEndings(join(work, "DEBIAN"));
      // Repack in place. --root-owner-group forces root:root without needing fakeroot.
      // -Zgzip pins gzip compression: modern dpkg-deb defaults to zstd (older dpkg / tools
      // can't read it), and xz is slow on this large payload — gzip is fast and installs
      // on every dpkg version. Must match electron-builder's deb.compression below.
      execFileSync("dpkg-deb", ["-Zgzip", "--build", "--root-owner-group", work, deb], { stdio: "inherit" });
      repacked = true;
      console.log(`[deb-dereference] ${deb}: dereferenced ${broken} hard-linked file(s)`);
      if (normalized.length > 0) {
        console.log(`[deb-dereference] ${deb}: normalized CRLF in control script(s): ${normalized.join(", ")}`);
      }
    } catch (err) {
      console.warn(`[deb-dereference] failed for ${deb}: ${(err && err.message) || err}`);
    } finally {
      if (work) rmSync(work, { recursive: true, force: true });
    }
    // 换行符是硬门槛：只要重打包成功过，控制脚本就必须是 LF，否则让这一轮构建红掉
    // （与仓库 check-lf.mjs 同口径）。重打包本身失败时保持原来的 fail-soft 行为。
    if (repacked) assertControlLineEndings(deb);
  }
  return [];
};

module.exports.assertControlLineEndings = assertControlLineEndings;
module.exports.normalizeControlLineEndings = normalizeControlLineEndings;
