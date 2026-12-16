import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink, readlink, lstat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "../..");
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
const shellPath = (value) => value.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);

// Only transformed hooks run: every system path is moved below this fixture.
// Privileged commands are stubs; ln/rm operate only on disposable fixture links.
async function fixture(t, { environment = "uat", link = "absent", alternatives = true, fail = "", os = "ubuntu" } = {}) {
  const base = path.join(repo, ".codex-artifacts/linux-hooks/tests");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(path.join(base, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rootShell = shellPath(root);
  // 实际程序是小写名，/usr/bin 入口是大小写混排的命令名，安装目录在 CMCC 父目录下。
  const executable = environment === "uat" ? "mobilework-uat" : "mobilework";
  const commandName = environment === "uat" ? "MobileWork-UAT" : "MobileWork";
  const installName = `CMCC/${commandName}`;
  const current = `${rootShell}/opt/${installName}/${executable}`;
  const linkPath = path.join(root, "usr/bin", commandName);
  for (const directory of ["commands", "usr/bin", "etc/alternatives", `opt/${installName}`]) await mkdir(path.join(root, directory), { recursive: true });
  await writeFile(path.join(root, `opt/${installName}/${executable}`), "fixture executable");
  await writeFile(path.join(root, `opt/${installName}/chrome-sandbox`), "fixture sandbox");
  await writeFile(path.join(root, "etc/os-release"), `ID=${os}\n`);
  await mkdir(path.join(root, "build"));
  for (const name of ["linux-after-install.sh"]) await writeFile(path.join(root, "build", name), await readFile(path.join(desktop, "build", name)));
  if (link === "file") await writeFile(linkPath, "administrator file");
  else if (link === "alternative") {
    await symlink(path.join(root, `opt/${installName}/${executable}`), path.join(root, "etc/alternatives", executable));
    await symlink(path.join(root, "etc/alternatives", executable), linkPath);
  } else if (link !== "absent") await symlink(link === "new" ? path.join(root, `opt/${installName}/${executable}`) : path.join(root, "foreign"), linkPath);
  const commands = {
    "update-alternatives": `printf "alternatives %s\\n" "$*" >> "$FIXTURE_LOG"
      [ "$FAIL_COMMAND" != alternatives ] || exit 1
      if [ "$1" = --install ]; then
        ln -sfn -- "$4" "${rootShell}/etc/alternatives/$3"
        ln -sfn -- "${rootShell}/etc/alternatives/$3" "$2"
      elif [ "$1" = --remove ] && [ "$(readlink "${rootShell}/etc/alternatives/$2")" = "$3" ]; then
        rm -f -- "${rootShell}/etc/alternatives/$2"
        for link in "${rootShell}"/usr/bin/*; do
          if [ "$(readlink "$link")" = "${rootShell}/etc/alternatives/$2" ]; then rm -f -- "$link"; fi
        done
      fi
      exit 0`,
    chown: 'printf "chown %s\\n" "$*" >> "$FIXTURE_LOG"; [ "$FAIL_COMMAND" != chown ]',
    chmod: 'printf "chmod %s\\n" "$*" >> "$FIXTURE_LOG"; [ "$FAIL_COMMAND" != chmod ]',
    tar: 'printf "tar %s\\n" "$*" >> "$FIXTURE_LOG"; [ "$FAIL_COMMAND" != tar ]',
    stat: 'if [ "$FAIL_COMMAND" = stat ]; then echo 0:0:755; else echo 0:0:4755; fi',
    "update-mime-database": 'printf "mime %s\\n" "$*" >> "$FIXTURE_LOG"',
    "update-desktop-database": 'printf "desktop %s\\n" "$*" >> "$FIXTURE_LOG"',
  };
  for (const [name, body] of Object.entries(commands)) await writeFile(path.join(root, "commands", name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  async function run(kind = "install", args = []) {
    let source = await readFile(kind === "install" ? path.join(root, "build/linux-after-install.sh") : path.join(desktop, `build/linux-after-${kind}.sh`), "utf8");
    source = source.replaceAll("${installDir}", `/opt/${installName}`).replaceAll("${commandName}", commandName).replaceAll("${executable}", executable)
      .replaceAll("/opt/", `${rootShell}/opt/`).replaceAll("/usr/", `${rootShell}/usr/`).replaceAll("/etc/", `${rootShell}/etc/`);
    // Hide alternatives even on Linux hosts where the actual command exists.
    const prelude = `PATH="${rootShell}/commands:$PATH"\n${alternatives ? "" : 'command() { if [ "$1" = -v ] && [ "$2" = update-alternatives ]; then return 1; fi; builtin command "$@"; }\ntype() { if [ "$1" = update-alternatives ]; then return 1; fi; builtin type "$@"; }\n'}`;
    const script = path.join(root, `${kind}.sh`);
    await writeFile(script, `#!/bin/bash\n${prelude}${source}`);
    const env = { ...process.env, MSYS: "winsymlinks:nativestrict", FIXTURE_LOG: `${rootShell}/commands.log`, FAIL_COMMAND: fail };
    delete env.SUDO_USER;
    delete env.PKEXEC_UID;
    const result = spawnSync(bash, [shellPath(script), ...args], { encoding: "utf8", timeout: 10_000, env });
    const log = await readFile(path.join(root, "commands.log"), "utf8").catch(() => "");
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return { ...result, log };
  }
  return { run, current, linkPath, root, executable, installName };
}

test("UAT install registers the command entry for the lowercase program and touches no other target", async (t) => {
  const f = await fixture(t);
  const run = await f.run();
  assert.ok(run.log.includes(`--install ${shellPath(f.linkPath)} ${f.executable} ${f.current} 100`), run.log);
  assert.doesNotMatch(run.log, /--remove/);
  assert.match(run.log, /chown root:root .*\/MobileWork-UAT\/chrome-sandbox/);
  assert.match(run.log, /chmod 4755 .*\/MobileWork-UAT\/chrome-sandbox/);
  assert.match(run.log, /mime .*\/usr\/share\/mime/);
  assert.match(run.log, /desktop .*\/usr\/share\/applications/);
});

test("production command entry /usr/bin/MobileWork resolves to the lowercase program", async (t) => {
  const f = await fixture(t, { environment: "prod", alternatives: false });
  await f.run();
  assert.equal(path.basename(f.linkPath), "MobileWork");
  assert.equal(shellPath(await readlink(f.linkPath)), f.current);
  assert.match(f.current, /\/opt\/CMCC\/MobileWork\/mobilework$/);
});

test("production reinstall keeps its existing alternative and identity", async (t) => {
  const f = await fixture(t, { environment: "prod" });
  await f.run();
  const run = await f.run();
  assert.ok(run.log.includes(` ${f.current} 100`), run.log);
  assert.doesNotMatch(run.log, /--remove|MobileWork-UAT/);
});

test("UOS 安装保留公共步骤且不再部署录制器授权", async (t) => {
  const f = await fixture(t, { os: "uos" });
  const result = await f.run();
  assert.match(result.log, /alternatives --install/);
  assert.match(result.log, /chmod 4755/);
  assert.match(result.log, /desktop/);
  assert.doesNotMatch(result.stderr, /Recorder|Input setup/);
  const installed = await readFile(path.join(f.root, "install.sh"), "utf8");
  assert.doesNotMatch(installed, /recorder|allow-local-users-fallback|uinput/);
});

test("install archives stay packaged (no install-time extraction) and registration still completes", async (t) => {
  for (const fail of ["", "tar"]) {
    const f = await fixture(t, { fail });
    const resources = path.join(f.root, "opt", f.installName, "resources");
    for (const directory of ["sidecar-archives", "resource-archives"]) await mkdir(path.join(resources, directory), { recursive: true });
    for (const name of ["python", "node", "libreoffice"]) await writeFile(path.join(resources, "sidecar-archives", `${name}.tar.gz`), "fixture");
    for (const name of ["presets", "opencode-plugin-seed"]) await writeFile(path.join(resources, "resource-archives", `${name}.tar.gz`), "fixture");
    const result = await f.run();
    // 安装期不解压：postinst 不再调用 tar，压缩包原样留着，由首次运行时解到用户组件目录。
    const extraction = result.log.split("\n").filter((line) => line.startsWith("tar "));
    assert.equal(extraction.length, 0, result.log);
    // 注册（alternatives/desktop entry）仍要完成，且走同一套无空格路径。
    assert.match(result.log, /desktop .*\/usr\/share\/applications/);
    for (const name of ["python", "node", "libreoffice"]) {
      assert.ok(existsSync(path.join(resources, "sidecar-archives", `${name}.tar.gz`)), "压缩包应保持原样");
    }
  }
});

test("an existing alternatives link stays usable across repeated install and is removed with the package", async (t) => {
  const f = await fixture(t, { link: "alternative" });
  await f.run();
  await f.run();
  assert.equal(shellPath(await readlink(path.join(f.root, "etc/alternatives", f.executable))), f.current);
  assert.equal(shellPath(await readlink(f.linkPath)), `${shellPath(f.root)}/etc/alternatives/${f.executable}`);
  await f.run("remove", ["upgrade", "1.0"]);
  assert.equal(shellPath(await readlink(path.join(f.root, "etc/alternatives", f.executable))), f.current);
  await f.run("remove", ["remove"]);
  assert.equal(await lstat(f.linkPath).then(() => true, () => false), false);
});

test("fallback replaces only package-owned links and is repeatable", async (t) => {
  for (const link of ["absent", "new"]) {
    const f = await fixture(t, { alternatives: false, link });
    await f.run();
    await f.run();
    const target = await readlink(f.linkPath);
    assert.equal(shellPath(target), f.current);
  }
});

test("install preserves foreign links and regular files with and without alternatives", async (t) => {
  for (const alternatives of [true, false]) for (const link of ["foreign", "file"]) {
    const f = await fixture(t, { alternatives, link });
    const before = link === "file" ? await readFile(f.linkPath, "utf8") : await readlink(f.linkPath);
    const run = await f.run();
    assert.equal(link === "file" ? await readFile(f.linkPath, "utf8") : await readlink(f.linkPath), before);
    assert.doesNotMatch(run.log, /alternatives/);
    assert.match(run.stderr, /preserv/);
  }
});

test("failed alternatives falls back safely without removing its old registration", async (t) => {
  const f = await fixture(t, { fail: "alternatives", link: "new" });
  const run = await f.run();
  assert.equal(shellPath(await readlink(f.linkPath)), f.current);
  assert.doesNotMatch(run.log, /--remove/);
  assert.match(run.stderr, /alternatives/);
});

test("sandbox ownership, mode and readback failures warn without failing install", async (t) => {
  for (const fail of ["chown", "chmod", "stat"]) {
    const f = await fixture(t, { fail });
    const run = await f.run();
    assert.match(run.stderr, /sandbox/);
    assert.match(run.log, /desktop/);
  }
});

test("deb upgrade and rpm upgrade leave the new registration untouched", async (t) => {
  for (const args of [["upgrade", "1.0"], ["1"], ["failed-upgrade"], ["abort-install"]]) {
    const f = await fixture(t, { link: "new" });
    const before = await readlink(f.linkPath);
    const run = await f.run("remove", args);
    assert.equal(await readlink(f.linkPath), before);
    assert.doesNotMatch(run.log, /alternatives/);
  }
});

test("actual deb/rpm removal removes only package alternatives and own direct links", async (t) => {
  for (const args of [["remove"], ["purge"], ["0"]]) for (const environment of ["uat", "prod"]) {
    const f = await fixture(t, { environment, link: "new" });
    const run = await f.run("remove", args);
    assert.ok(run.log.includes(`--remove ${f.executable} ${f.current}`), run.log);
    assert.equal(await lstat(f.linkPath).then(() => true, () => false), false);
  }
});

test("removal preserves unrelated files and links even without alternatives", async (t) => {
  for (const link of ["file", "foreign"]) {
    const f = await fixture(t, { alternatives: false, link });
    const before = link === "file" ? await readFile(f.linkPath, "utf8") : await readlink(f.linkPath);
    await f.run("remove", ["remove"]);
    assert.equal(link === "file" ? await readFile(f.linkPath, "utf8") : await readlink(f.linkPath), before);
  }
});

test("removal without alternatives deletes only owned direct links and preserves user files", async (t) => {
  for (const link of ["new"]) {
    const f = await fixture(t, { alternatives: false, link });
    const userFile = path.join(f.root, "opt", f.installName, "local-debug.py");
    await writeFile(userFile, "user addition");
    await f.run("remove", ["remove"]);
    await f.run("remove", ["purge"]);
    assert.equal(await lstat(f.linkPath).then(() => true, () => false), false);
    assert.equal(await readFile(userFile, "utf8"), "user addition");
  }
});
