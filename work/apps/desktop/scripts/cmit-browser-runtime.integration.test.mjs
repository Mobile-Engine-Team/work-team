import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CMIT_BUILD_DIR, ensureBundledCmitBrowser, verifyCmitBrowser } from "./cmit-browser-runtime.mjs";
import { ensureShellInitDir, shellInitEnv } from "../electron/mobilework/shell-init.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { assertBundledCmitBrowser } = createRequire(import.meta.url)("./electron-after-pack.cjs");
function temporary(t) {
  const root = mkdtempSync(join(HERE, ".cmit-runtime-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const sourcePython = resolve(HERE, "../resources/sidecars/python");
const sourceInterpreter = join(sourcePython, process.platform === "win32" ? "python.exe" : "bin/python3");

test("real cmit-browser runs through the command tool's direct Bash shell spawn", {
  skip: process.platform === "win32" || !existsSync("/bin/bash") || !existsSync(sourceInterpreter),
}, async (t) => {
  const root = temporary(t);
  const home = join(root, "home");
  mkdirSync(home);
  const dirs = await ensureShellInitDir({ userDataDir: join(root, "安装 空格 '$`") });
  const bin = join(sourcePython, "bin");
  const env = { ...process.env, HOME: home, PATH: "/usr/bin:/bin", PIP_NO_INDEX: "1" };
  Object.assign(env, shellInitEnv({ strategy: "bash-wrapper", dirs, env, sidecarDirs: [bin] }));
  const version = verifyCmitBrowser({ pythonDir: sourcePython });
  const result = spawnSync('command -v cmit-browser; cmit-browser version; printf "%s\\n" "$HOME"', {
    shell: dirs.bashWrapper, env, cwd: home, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(join(bin, "cmit-browser")), result.stdout);
  assert.ok(result.stdout.includes(`CLI: ${version}`), result.stdout);
  assert.equal(result.stdout.trim().split("\n").at(-1), home);
});

test("real Python verifies locked versions, CLI imports and pip dependencies", { skip: !existsSync(sourceInterpreter) }, (t) => {
  const version = verifyCmitBrowser({ pythonDir: sourcePython, checkLauncher: false });
  assert.match(version, /^\d+\.\d+\.\d+/);
  const buildDir = join(temporary(t), "skill");
  cpSync(CMIT_BUILD_DIR, buildDir, { recursive: true });
  const lock = join(buildDir, "requirements.lock");
  writeFileSync(lock, readFileSync(lock, "utf8").replace(/^psutil==[^ \n]+/m, "psutil==0.0.0"));
  assert.throws(() => verifyCmitBrowser({ pythonDir: sourcePython, buildDir, checkLauncher: false }), /psutil version mismatch/);
  writeFileSync(lock, readFileSync(lock, "utf8").replace("psutil==0.0.0", "nonexistent-runtime-fixture==0.0.0"));
  assert.throws(() => verifyCmitBrowser({ pythonDir: sourcePython, buildDir, checkLauncher: false }), /nonexistent-runtime-fixture/);
  assert.throws(() => verifyCmitBrowser({ pythonDir: sourcePython, checkLauncher: false,
    run: (command, args, options) => {
      const patched = [...args];
      const script = patched.indexOf("-c") + 1;
      patched[script] = 'import importlib.metadata as m\noriginal=m.version\nm.version=lambda name: "0.0.0" if name == "cmit-browser" else original(name)\n' + patched[script];
      return spawnSync(command, patched, options);
    },
  }), /cmit-browser version mismatch/);
});

const isWindows = process.platform === "win32";
const shell = isWindows ? "powershell.exe" : existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash";
test("relocated CLI uses bundled Python through the Agent shell initialization", {
  skip: !existsSync(sourceInterpreter) || (!isWindows && !existsSync(shell)),
}, async (t) => {
  const root = temporary(t);
  const pythonDir = join(root, "安装 空格", "python");
  cpSync(sourcePython, pythonDir, { recursive: true, verbatimSymlinks: true,
    filter: (source) => basename(source) !== "__pycache__",
  });
  const home = join(root, "home");
  const fakeBin = join(root, "old-cli-pyenv");
  mkdirSync(home);
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, isWindows ? "cmit-browser.cmd" : "cmit-browser"), isWindows ? "@exit /b 99\r\n" : "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  writeFileSync(join(home, shell.endsWith("zsh") ? ".zshrc" : ".bashrc"), `export PATH="${fakeBin}:$PATH"\n`);
  const env = { ...process.env, HOME: home, USERPROFILE: home, PIP_NO_INDEX: "1" };
  const prepared = ensureBundledCmitBrowser({ pythonDir, env });
  assert.equal(prepared.installed, false, "offline fixture must not install");
  const bin = join(pythonDir, isWindows ? "Scripts" : "bin");
  const launcher = join(bin, isWindows ? "cmit-browser.cmd" : "cmit-browser");
  let shellCommand = shell;
  let args;
  if (isWindows) {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
    env[pathKey] = `${bin};${pythonDir};${fakeBin};${env[pathKey]}`;
    args = ["-NoProfile", "-Command", '(Get-Command cmit-browser).Source; cmit-browser version; python -B -c "import sys; print(sys.executable)"; exit $LASTEXITCODE'];
  } else {
    const dirs = await ensureShellInitDir({ userDataDir: root });
    const strategy = shell.endsWith("zsh") ? "zdotdir" : "bash-wrapper";
    Object.assign(env, shellInitEnv({ strategy, dirs, env, sidecarDirs: [bin] }));
    shellCommand = strategy === "bash-wrapper" ? dirs.bashWrapper : shell;
    const source = strategy === "zdotdir" ? 'source "$ZDOTDIR/.zshrc"' : 'source ~/.bashrc';
    args = ["-l", "-c", `${source}; command -v cmit-browser; cmit-browser version; python3 -B -c "import sys; print(sys.executable)"`];
  }
  const result = spawnSync(shellCommand, args, { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(launcher), result.stdout);
  assert.ok(result.stdout.includes(`CLI: ${prepared.version}`), result.stdout);
  assert.ok(result.stdout.includes(join(pythonDir, isWindows ? "python.exe" : "bin/python3")), result.stdout);
  // Wrapper must preserve exit codes and quoted arguments without falling through to the old CLI.
  const pollutedEnv = { ...env, PYTHONHOME: fakeBin, PYTHONPATH: fakeBin };
  const invalid = isWindows
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", `& '${launcher.replaceAll("'", "''")}' 'unknown command with spaces'; exit $LASTEXITCODE`], { env: pollutedEnv, encoding: "utf8" })
    : spawnSync(launcher, ["unknown command with spaces"], { env: pollutedEnv, encoding: "utf8" });
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.match(invalid.stderr, /unknown command with spaces/);
  const pending = [pythonDir];
  while (pending.length) {
    for (const entry of readdirSync(pending.pop(), { withFileTypes: true })) {
      assert.notEqual(entry.name, "__pycache__", "CLI must not create caches in the bundled runtime");
      if (entry.isDirectory()) pending.push(join(entry.parentPath, entry.name));
    }
  }
  if (!isWindows) await assertBundledCmitBrowser(dirname(pythonDir));
});
