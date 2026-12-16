import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  ARCHIVE_COMPRESSION,
  archiveExtensionForComponent,
  archiveFileExtension,
  bundledSidecarArchiveNames,
  archiveParamsEnvKey,
  buildArchiveMetaContent,
  createSidecarArchives,
  ensurePackagedSidecarArchives,
  extractSidecarArchives,
  extractStateMatches,
  pickArchive,
  readArchiveIdentity,
  readExtractFailures,
  removeOtherFormatArchives,
  resolve7zCommand,
  resolveArchiveFormat,
  resolveArchiveParams,
  resolveExtractParams,
  resolveTarCommand,
  runTarSync,
  SIDECAR_ARCHIVE_SPECS,
  writeExtractFailure,
} from "../electron/mobilework/sidecar-archives.mjs";

describe("sidecar-archives", () => {
  it("归档保留「指向目录的符号链接」：丢链接会让 macOS 签名封存失效", async () => {
    // Windows 随包解压器是 7zr.exe（仅 7z 格式、不支持 -snl），符号链接只能按普通文件入档，
    // 解出来必然不是链接；这条覆盖的是 macOS 签名封存（sealed resource），只能在 Linux/mac 验。
    if (process.platform === "win32") return;
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-symlink-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      const realDir = path.join(pythonDir, "lib", "real");
      await mkdir(realDir, { recursive: true });
      await writeFile(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n", "utf8");
      await writeFile(path.join(realDir, "f.txt"), "ok\n", "utf8");
      // 带 `..` 的相对目录链接：7z 会判为「危险符号链接」并在解压时跳过
      //（LibreOffice 的 Contents/MacOS/urelibs -> ../Frameworks 就是这种形态），
      // 必须由解压侧按「解析后仍在解压根内」校验后才重建，否则 macOS 封存失效。
      await mkdir(path.join(pythonDir, "lib", "sub"), { recursive: true });
      await symlink("../real", path.join(pythonDir, "lib", "sub", "dirlink"));

      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
      });

      const destRoot = path.join(root, "extracted");
      extractSidecarArchives({
        archiveRoot: archiveDir,
        destSidecarRoot: destRoot,
        tarCommand: resolveTarCommand(),
      });

      const linkPath = path.join(destRoot, "python", "lib", "sub", "dirlink");
      assert.equal(lstatSync(linkPath).isSymbolicLink(), true, "目录符号链接必须往返存活");
      assert.equal(readlinkSync(linkPath), "../real");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates and extracts python archive idempotently", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-archives-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");

      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
      });

      const destRoot = path.join(root, "extracted");
      const first = extractSidecarArchives({
        archiveRoot: archiveDir,
        destSidecarRoot: destRoot,
        tarCommand: resolveTarCommand(),
      });
      assert.deepEqual(first.extracted, ["python"]);
      assert.equal(existsSync(path.join(destRoot, "python", "hello.txt")), true);

      await rm(path.join(destRoot, "python", "hello.txt"));
      const second = extractSidecarArchives({
        archiveRoot: archiveDir,
        destSidecarRoot: destRoot,
        tarCommand: resolveTarCommand(),
      });
      assert.deepEqual(second.extracted, []);
      assert.deepEqual(second.skipped, ["python"]);
      assert.equal(existsSync(path.join(destRoot, "python", "hello.txt")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears the component's own failure marker after a successful re-extraction", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-component-failure-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["python"],
      });

      const destRoot = path.join(root, "extracted");
      const stale = writeExtractFailure(destRoot, "python", new Error("上一轮失败"));
      assert.equal(existsSync(stale.file), true);

      const result = extractSidecarArchives({
        archiveRoot: archiveDir,
        destSidecarRoot: destRoot,
        tarCommand: resolveTarCommand(),
      });

      assert.deepEqual(result.extracted, ["python"]);
      assert.equal(existsSync(stale.file), false);
      assert.deepEqual(readExtractFailures(destRoot), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("defaults to 7z and keeps tar.gz as an explicit opt-out", () => {
    assert.equal(resolveArchiveFormat(""), "7z");
    assert.equal(resolveArchiveFormat("lzma2"), "7z");
    assert.equal(resolveArchiveFormat("7zip"), "7z");
    assert.equal(resolveArchiveFormat("tar.gz"), "tar.gz");
    assert.equal(resolveArchiveFormat("gzip"), "tar.gz");
  });

  it("removes the other format archive so both never ship together", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-archives-"));
    try {
      const outDir = path.join(root, "archives");
      await mkdir(outDir, { recursive: true });
      await writeFile(path.join(outDir, "python.tar.gz"), "stale", "utf8");
      removeOtherFormatArchives(outDir, "python", "7z");
      assert.equal(existsSync(path.join(outDir, "python.tar.gz")), false);
      await writeFile(path.join(outDir, "python.7z"), "kept", "utf8");
      removeOtherFormatArchives(outDir, "python", "7z");
      assert.equal(existsSync(path.join(outDir, "python.7z")), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rebuilds the archive from scratch so files removed from the source tree do not linger", async () => {
    // 7z 的 a 是新增/更新：不在压缩前删掉旧归档，重建会保留已从源树删除的条目。
    if (!existsSync(resolve7zCommand())) return; // 环境没有随包 7z 时跳过

    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-archives-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "stale.txt"), "stale\n", "utf8");

      createSidecarArchives({ sidecarDir, outDir: archiveDir, archiveFormat: "7z", force: true });
      await rm(path.join(pythonDir, "stale.txt"));
      createSidecarArchives({ sidecarDir, outDir: archiveDir, archiveFormat: "7z", force: true });

      const destRoot = path.join(root, "extracted");
      extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot, archiveFormat: "7z" });
      assert.equal(existsSync(path.join(destRoot, "python", "stale.txt")), false);
      assert.equal(existsSync(path.join(destRoot, "python", SIDECAR_ARCHIVE_SPECS.python.markerFile)), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("半成品目录（有 .meta 无 .done）先删后解，不会被误判成已解好", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-partial-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      createSidecarArchives({ sidecarDir, outDir: archiveDir, force: true });
      // 有 .meta（归档侧元数据齐全），没有 .done —— 正是"解压到一半被杀"的形态。
      assert.equal(existsSync(path.join(archiveDir, "python.meta")), true);

      const destRoot = path.join(root, "extracted");
      assert.deepEqual(extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot }).extracted, ["python"]);

      const donePath = path.join(destRoot, ".extract-state", "python.done");
      assert.equal(existsSync(donePath), true, "成功解压后必须有 .done");
      await rm(donePath);
      // 半成品：缺文件 + 多出垃圾文件，重解时必须整目录换掉
      await rm(path.join(destRoot, "python", "hello.txt"));
      await writeFile(path.join(destRoot, "python", "stale.txt"), "stale\n", "utf8");

      const result = extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      assert.deepEqual(result.extracted, ["python"], "无 .done 时必须重解");
      assert.equal(await readFile(path.join(destRoot, "python", "hello.txt"), "utf8"), "ok\n");
      assert.equal(existsSync(path.join(destRoot, "python", "stale.txt")), false, "半成品目录必须先删后解");
      assert.equal(existsSync(donePath), true);
      const marker = JSON.parse(await readFile(donePath, "utf8"));
      assert.equal(marker.format, "7z");
      assert.equal(marker.archive.name, "python.7z");
      assert.equal(typeof marker.archive.sha256, "string");
      assert.equal(marker.archive.sha256.length, 64, ".done 必须记内容哈希，mtime 只作日志");
      assert.ok(marker.archive.size > 0 && marker.archive.mtimeMs > 0);
      assert.ok(String(marker.params).includes("-t7z"));
      assert.equal(typeof marker.files, "number");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("归档内容不变、mtime 被重装刷新时仍复用（不再整包重解）", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-mtime-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      createSidecarArchives({ sidecarDir, outDir: archiveDir, force: true });

      const destRoot = path.join(root, "extracted");
      assert.deepEqual(extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot }).extracted, ["python"]);

      // NSIS 同版本重装：字节没变，mtime 刷新。旧实现拿 mtime 当身份，这里会把 6 个组件全重解。
      const archivePath = path.join(archiveDir, "python.7z");
      const future = new Date(Date.now() + 60_000);
      await utimes(archivePath, future, future);

      const result = extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      assert.deepEqual(result.extracted, [], "内容一致时不得重解");
      assert.deepEqual(result.skipped, ["python"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("归档内容变化（size 或哈希变）时重解", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-content-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      createSidecarArchives({ sidecarDir, outDir: archiveDir, force: true });
      const destRoot = path.join(root, "extracted");
      extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      const archivePath = path.join(archiveDir, "python.7z");
      const targetDir = path.join(destRoot, "python");
      const params = resolveExtractParams("python", { format: "7z" });
      const matches = (hashFile) => extractStateMatches(destRoot, "python", {
        archivePath, format: "7z", params, targetDir, ...(hashFile ? { hashFile } : {}),
      });
      assert.equal(matches(), true, "同内容同 size 应命中");

      // 内容变了、size 恰好不变：哈希对不上就重解。
      assert.equal(matches(() => "0".repeat(64)), false);
      // 上传的归档换了包：size 变了直接判不命中（不必再算哈希）。
      await writeFile(archivePath, "size-changed", "utf8");
      assert.equal(matches(() => "0".repeat(64)), false);
      const identity = readArchiveIdentity(archivePath);
      assert.equal(identity.size, "size-changed".length);
      assert.equal(identity.sha256.length, 64);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("锁被另一个实例占着时跳过该组件：不删目录、不解压、不写 .done", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-lock-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      createSidecarArchives({ sidecarDir, outDir: archiveDir, force: true });

      const destRoot = path.join(root, "extracted");
      extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      const stateDir = path.join(destRoot, ".extract-state");
      // 需要重解的现场：完成标记不在，但另一实例正持锁（pid 活着、时间戳新鲜）。
      await rm(path.join(stateDir, "python.done"));
      await writeFile(path.join(destRoot, "python", "local-edit.txt"), "mine\n", "utf8");
      const lockPath = path.join(stateDir, "python.lock");
      await writeFile(lockPath, `${process.pid}\n${new Date().toISOString()}\n`, "utf8");

      const result = extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      assert.deepEqual(result.locked, ["python"]);
      assert.deepEqual(result.extracted, []);
      // 目录保持原样（没被删、没被重解）、不写完成标记、别人的锁也不动
      assert.equal(await readFile(path.join(destRoot, "python", "local-edit.txt"), "utf8"), "mine\n");
      assert.equal(existsSync(path.join(stateDir, "python.done")), false);
      assert.equal(existsSync(lockPath), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("buildArchiveMetaContent includes python package fingerprint", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-archives-"));
    try {
      const pythonDir = path.join(root, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(path.join(pythonDir, SIDECAR_ARCHIVE_SPECS.python.markerFile), "3.13.0\n", "utf8");
      await writeFile(path.join(pythonDir, ".mobilework-py-packages"), "abc123\n", "utf8");
      const meta = buildArchiveMetaContent(pythonDir, SIDECAR_ARCHIVE_SPECS.python);
      assert.match(meta, /^3\.13\.0\n\.mobilework-py-packages=abc123$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("skips externalized components even when a stale source tree exists", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-external-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      const loDir = path.join(sidecarDir, "libreoffice");
      await mkdir(pythonDir, { recursive: true });
      await mkdir(loDir, { recursive: true });
      await writeFile(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      await writeFile(path.join(loDir, ".mobilework-libreoffice-version"), "25.8.7-test\n", "utf8");
      await writeFile(path.join(loDir, "soffice"), "binary\n", "utf8");

      // 上一次构建的残留归档必须被清掉，否则 yml 的 **/* 会把它拷进安装包。
      await mkdir(archiveDir, { recursive: true });
      const extension = archiveFileExtension(resolveArchiveFormat());
      await writeFile(path.join(archiveDir, `libreoffice.${extension}`), "stale\n", "utf8");
      await writeFile(path.join(archiveDir, "libreoffice.meta"), "stale\n", "utf8");

      const created = createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
      });

      assert.deepEqual(created, ["python"], "默认外置：libreoffice 不得产出归档");
      assert.equal(existsSync(path.join(archiveDir, `libreoffice.${extension}`)), false);
      assert.equal(existsSync(path.join(archiveDir, "libreoffice.meta")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("去掉了运行时开关：随包名单由代码常量决定，组件包构建仍可显式索取", async () => {
    assert.deepEqual(bundledSidecarArchiveNames(), ["python", "node"]);

    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-bundle-lo-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const loDir = path.join(sidecarDir, "libreoffice");
      await mkdir(loDir, { recursive: true });
      await writeFile(path.join(loDir, ".mobilework-libreoffice-version"), "25.8.7-test\n", "utf8");
      await writeFile(path.join(loDir, "soffice"), "binary\n", "utf8");

      // 组件包构建入口按名字显式索取：仍能产出归档（第二步复用同一条路径）。
      const created = createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["libreoffice"],
      });
      assert.deepEqual(created, ["libreoffice"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // CI（GitHub windows-latest）归档 presets 时 bsdtar 曾以 0xC0000005 崩溃，
  // 同内容本机复现不了；runTarSync 须对这种瞬态崩溃重试一次，其余失败照常抛出。
  it("runTarSync retries once on transient access violation and still fails when it persists", {
    skip: process.platform !== "win32" && "0xC0000005 退出码仅在 Windows 完整回传",
  }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-tar-retry-"));
    try {
      const counter = path.join(root, "count");
      const fakeTar = path.join(root, "fake-tar.mjs");
      await writeFile(counter, "0", "utf8");
      const source = `
        import { readFileSync, writeFileSync } from "node:fs";
        const count = Number(readFileSync(process.argv[2], "utf8")) + 1;
        writeFileSync(process.argv[2], String(count));
        process.exit(count <= Number(process.argv[3]) ? 3221225477 : 0);
      `;
      await writeFile(fakeTar, source, "utf8");
      // 前 1 次访问违例、第 2 次成功：重试后不抛，共执行 2 次。
      runTarSync(process.execPath, [fakeTar, counter, "1"]);
      assert.equal(readFileSync(counter, "utf8"), "2");
      // 持续崩溃：只多重试一次，仍失败并带退出码。
      assert.throws(
        () => runTarSync(process.execPath, [fakeTar, counter, "99"]),
        /failed: exit 3221225477/,
      );
      assert.equal(readFileSync(counter, "utf8"), "4");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ensurePackagedSidecarArchives", () => {
  it("no-ops on non-windows platforms", () => {
    if (process.platform === "win32") return;
    assert.equal(ensurePackagedSidecarArchives({ resourcesPath: "/tmp/fake-resources" }), null);
  });

  it("extracts archives into resources/sidecars on Windows", async () => {
    if (process.platform !== "win32") return;
    if (!existsSync(resolveTarCommand())) return;

    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-runtime-"));
    try {
      const resourcesPath = path.join(root, "resources");
      const sidecarDir = path.join(resourcesPath, "sidecars");
      const archiveDir = path.join(resourcesPath, "sidecar-archives");
      const nodeDir = path.join(sidecarDir, "node");
      await mkdir(nodeDir, { recursive: true });
      await writeFile(path.join(nodeDir, ".mobilework-node-version"), "22.0.0\n", "utf8");
      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
      });

      const extractedRoot = ensurePackagedSidecarArchives({ resourcesPath });
      assert.equal(extractedRoot, null);
      assert.equal(
        existsSync(path.join(resourcesPath, "sidecars", "node", ".mobilework-node-version")),
        true,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears the previous aggregate failure marker after a successful run", async () => {
    if (process.platform !== "win32") return;
    if (!existsSync(resolveTarCommand())) return;

    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-aggregate-"));
    try {
      const resourcesPath = path.join(root, "resources");
      const sidecarDir = path.join(resourcesPath, "sidecars");
      const archiveDir = path.join(resourcesPath, "sidecar-archives");
      const nodeDir = path.join(sidecarDir, "node");
      await mkdir(nodeDir, { recursive: true });
      await writeFile(path.join(nodeDir, ".mobilework-node-version"), "22.0.0\n", "utf8");
      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        tarCommand: resolveTarCommand(),
        force: true,
        names: ["node"],
      });

      const targetRoot = path.join(root, "components");
      const stale = writeExtractFailure(targetRoot, "sidecar-archives", new Error("上一轮整体失败"));
      assert.equal(existsSync(stale.file), true);

      const extractedRoot = ensurePackagedSidecarArchives({ resourcesPath, targetRoot });

      assert.equal(extractedRoot, targetRoot);
      assert.equal(existsSync(stale.file), false);
      assert.deepEqual(readExtractFailures(targetRoot), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("archive compression params", () => {
  it("默认全组件走 7z + LZMA2 大字典；Windows 单独降字典（32 位 7zr.exe 吃不下 256m）", () => {
    const names = ["python", "node", "libreoffice", "presets", "opencode-plugin-seed"];
    for (const platform of ["linux", "darwin"]) {
      for (const name of names) {
        const params = resolveArchiveParams(name, { platform });
        assert.deepEqual(params, resolveArchiveParams("node", { platform }));
        assert.ok(params.includes("-t7z") && params.includes("-m0=lzma2") && params.includes("-mx=9"));
        assert.ok(params.includes("-md=256m") && params.includes("-mfb=273"));
        assert.ok(params.includes("-ms=on"), "必须保持 solid，避免大字典在零散小文件上失效");
        assert.equal(archiveExtensionForComponent(name, { format: "7z", platform }), "7z");
      }
    }
    for (const name of names) {
      const params = resolveArchiveParams(name, { platform: "win32" });
      assert.deepEqual(params, resolveArchiveParams("node", { platform: "win32" }), `${name} 必须与同平台默认档一致`);
      assert.ok(params.includes("-md=64m"), `${name} 在 Windows 必须走 64m 字典档`);
      assert.equal(params.includes("-md=256m"), false);
      assert.ok(params.includes("-t7z") && params.includes("-m0=lzma2") && params.includes("-mx=9"));
      assert.ok(params.includes("-mfb=273") && params.includes("-ms=on"));
    }
    // 未知组件回落到默认档，不抛错（新增 sidecar/resource 时不会突然断档）
    assert.ok(resolveArchiveParams("brand-new-component", { platform: "linux" }).includes("-t7z"));
    assert.ok(resolveArchiveParams("brand-new-component", { platform: "win32" }).includes("-md=256m"));
    assert.deepEqual(Object.keys(ARCHIVE_COMPRESSION).sort(), names.sort());
  });

  it("xz 档位靠参数选中，扩展名跟着参数走", () => {
    const xz = { MOBILEWORK_ARCHIVE_PARAMS_PYTHON: "-txz -mx=9" };
    assert.equal(archiveExtensionForComponent("python", { format: "7z", platform: "linux", env: xz }), "xz");
    assert.equal(archiveExtensionForComponent("python", { format: "7z", platform: "win32", env: xz }), "xz");
    assert.equal(archiveExtensionForComponent("node", { format: "7z", platform: "linux", env: xz }), "7z");
    // 非 7z 模式参数表不参与，仍按格式取扩展名
    assert.equal(archiveExtensionForComponent("python", { format: "tar.gz", platform: "linux", env: xz }), "tar.gz");
    assert.equal(archiveFileExtension("xz"), "xz");
    assert.equal(archiveFileExtension("7z"), "7z");
  });

  it("环境变量按组件覆盖参数（组件名的连字符换成下划线）", () => {
    assert.equal(archiveParamsEnvKey("opencode-plugin-seed"), "MOBILEWORK_ARCHIVE_PARAMS_OPENCODE_PLUGIN_SEED");
    const env = { MOBILEWORK_ARCHIVE_PARAMS_PYTHON: "-t7z -m0=lzma2 -md=64m -mx=9 -ms=on" };
    assert.deepEqual(resolveArchiveParams("python", { platform: "linux", env }), [
      "-t7z", "-m0=lzma2", "-md=64m", "-mx=9", "-ms=on",
    ]);
    // 覆盖只作用于被点名的组件
    assert.equal(archiveExtensionForComponent("python", { format: "7z", platform: "linux", env }), "7z");
    assert.deepEqual(
      resolveArchiveParams("node", { platform: "linux", env }),
      resolveArchiveParams("node", { platform: "linux" }),
    );
    // 空值与未设置等价，走表里的默认档
    assert.deepEqual(
      resolveArchiveParams("python", { platform: "linux", env: { MOBILEWORK_ARCHIVE_PARAMS_PYTHON: "  " } }),
      resolveArchiveParams("python", { platform: "linux" }),
    );
  });

  it("pickArchive 按存在的文件认格式，xz 也在识别范围内", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-pick-archive-"));
    try {
      await writeFile(path.join(root, "python.xz"), "fixture", "utf8");
      assert.deepEqual(pickArchive(root, "python"), {
        archivePath: path.join(root, "python.xz"),
        format: "xz",
      });
      assert.equal(pickArchive(root, "node"), null);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("xz 档位（可选项：靠参数覆盖启用，载荷必须保留符号链接）", () => {
  it("产出 .xz 并两步解回，符号链接、点文件与 meta 复用判定都成立", async () => {
    const sevenZip = resolve7zCommand();
    if (process.platform !== "linux" || !existsSync(sevenZip)) return;

    const root = await mkdtemp(path.join(os.tmpdir(), "mw-sidecar-xz-"));
    try {
      const sidecarDir = path.join(root, "sidecars");
      const archiveDir = path.join(root, "archives");
      const pythonDir = path.join(sidecarDir, "python");
      const nested = path.join(pythonDir, "lib");
      await mkdir(nested, { recursive: true });
      await writeFile(path.join(pythonDir, ".mobilework-py-version"), "3.13.0-test\n", "utf8");
      await writeFile(path.join(pythonDir, "hello.txt"), "ok\n", "utf8");
      await writeFile(path.join(nested, "payload.bin"), "payload\n", "utf8");
      await symlink("payload.bin", path.join(nested, "payload.link"));

      createSidecarArchives({
        sidecarDir,
        outDir: archiveDir,
        archiveFormat: "7z",
        force: true,
        env: { MOBILEWORK_ARCHIVE_PARAMS_PYTHON: "-txz -mx=9" },
      });
      assert.equal(existsSync(path.join(archiveDir, "python.xz")), true, "参数选了 -txz 就该产出 python.xz");
      assert.equal(existsSync(path.join(archiveDir, "python.7z")), false);
      // 中间 tar 只应存在于临时目录，归档目录里不留残片
      assert.deepEqual(
        (await readdir(archiveDir)).filter((name) => name.includes("stage") || name.endsWith(".tmp")),
        [],
      );

      const destRoot = path.join(root, "extracted");
      const first = extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      assert.deepEqual(first.extracted, ["python"]);
      assert.equal(existsSync(path.join(destRoot, "python", ".mobilework-py-version")), true);
      assert.equal(existsSync(path.join(destRoot, "python", "lib", "payload.bin")), true);
      assert.equal(
        lstatSync(path.join(destRoot, "python", "lib", "payload.link")).isSymbolicLink(),
        true,
        "xz 档位的 tar 层用 GNU tar，符号链接要原样带过来（7-Zip 打 tar 会解引用、载荷翻倍）",
      );
      // 解压后不留临时目录
      assert.deepEqual(
        (await readdir(destRoot)).filter((name) => name.includes("stage")),
        [],
      );

      // 复用判定依赖解出来的 meta 内容，能 skip 说明点文件确实在归档里
      const second = extractSidecarArchives({ archiveRoot: archiveDir, destSidecarRoot: destRoot });
      assert.deepEqual(second.extracted, []);
      assert.deepEqual(second.skipped, ["python"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("extracts only the selected sidecars while preserving the default bundled-sidecar behavior", async () => {
    const scratch = path.resolve(".codex-artifacts", "sidecar-archive-tests");
    await mkdir(scratch, { recursive: true });
    const root = await mkdtemp(path.join(scratch, "selected-"));
    try {
      const sidecarDir = path.join(root, "source");
      const archiveRoot = path.join(root, "archives");
      // 外置后默认随包只有 python/node（libreoffice 需显式索取，见上面的外置用例）。
      for (const name of ["python", "node"]) {
        const source = path.join(sidecarDir, name);
        await mkdir(source, { recursive: true });
        await writeFile(path.join(source, SIDECAR_ARCHIVE_SPECS[name].markerFile), "test-version\n");
      }
      createSidecarArchives({ sidecarDir, outDir: archiveRoot });
      const allRoot = path.join(root, "all");
      assert.deepEqual(extractSidecarArchives({ archiveRoot, destSidecarRoot: allRoot }).extracted,
        ["python", "node"]);

      // 未选中的坏归档不得影响本次解压（证明 names 是"按需解"，不是"先全解再筛"）。
      await writeFile(path.join(archiveRoot, "node.tar.gz"), "broken archive");
      const selectedRoot = path.join(root, "selected");
      const selected = extractSidecarArchives({ archiveRoot, destSidecarRoot: selectedRoot, names: ["python"] });
      assert.deepEqual(selected.extracted, ["python"]);
      assert.deepEqual(selected.skipped, []);
      assert.equal(existsSync(path.join(selectedRoot, "node")), false);
      const emptySelection = extractSidecarArchives({ archiveRoot, destSidecarRoot: selectedRoot, names: [] });
      assert.deepEqual(emptySelection.extracted, []);
      assert.deepEqual(emptySelection.skipped, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
