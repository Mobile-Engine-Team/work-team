import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

import {
  BASH_WRAPPER_ENV,
  SIDECAR_PATH_ENV,
  USER_HOME_ENV,
  USER_ZDOTDIR_ENV,
  ensureShellInitDir,
  resolveShellStrategy,
  shellInitEnv,
} from "./shell-init.mjs";

const run = promisify(execFile);

/**
 * 让预置 sidecar 组件稳定赢过用户系统上的同名组件。
 *
 * 这里锁三件事：决策表（哪个平台/shell 需要介入）、生成文件的关键不变量、以及
 * PATH 去重。真正的「login shell 会不会推翻顺序」是 shell 行为，用真 zsh/bash
 * 跑一遍才算数，见文件末尾那两个集成用例。
 */

let tempRoot = "";
let dirs = null;

before(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "mw-shell-init-"));
  dirs = await ensureShellInitDir({ userDataDir: tempRoot });
});

after(async () => {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

describe("resolveShellStrategy 决策表", () => {
  it("Windows 一律不介入：pwsh 走 -NoProfile、cmd 走 /c，都不读 profile", () => {
    // 回归护栏：Windows 现状本就是对的，任何让它开始介入的改动都应该在这里失败。
    for (const shellPath of ["", "C:\\Windows\\System32\\cmd.exe", "pwsh.exe", "/bin/bash"]) {
      assert.equal(resolveShellStrategy({ platform: "win32", shellPath }), "none");
    }
  });

  it("zsh 走 ZDOTDIR", () => {
    assert.equal(resolveShellStrategy({ platform: "darwin", shellPath: "/bin/zsh" }), "zdotdir");
    assert.equal(resolveShellStrategy({ platform: "linux", shellPath: "/usr/bin/zsh" }), "zdotdir");
  });

  it("SHELL 未设时也走 ZDOTDIR —— OpenCode 的默认就是 /bin/zsh", () => {
    assert.equal(resolveShellStrategy({ platform: "darwin" }), "zdotdir");
    assert.equal(resolveShellStrategy({ platform: "darwin", shellPath: "   " }), "zdotdir");
  });

  it("fish / nu 走 ZDOTDIR —— OpenCode 显式 deny 后回落 /bin/zsh", () => {
    assert.equal(resolveShellStrategy({ platform: "darwin", shellPath: "/opt/homebrew/bin/fish" }), "zdotdir");
    assert.equal(resolveShellStrategy({ platform: "linux", shellPath: "/usr/bin/nu" }), "zdotdir");
  });

  it("bash 走 wrapper —— 它没有 ZDOTDIR 那样的重定向变量", () => {
    assert.equal(resolveShellStrategy({ platform: "linux", shellPath: "/bin/bash" }), "bash-wrapper");
  });

  it("sh / dash / ksh 及未知 shell 不介入 —— 它们走 [\"-c\"]，本就不读 dotfile", () => {
    for (const shellPath of ["/bin/sh", "/bin/dash", "/bin/ksh", "/usr/local/bin/xonsh"]) {
      assert.equal(resolveShellStrategy({ platform: "linux", shellPath }), "none");
    }
  });
});

describe("shellInitEnv", () => {
  const sidecarDirs = ["/sidecars/python/bin", "/sidecars/node/bin"];

  it("zdotdir：ZDOTDIR 指向托管目录，用户原有 ZDOTDIR 被保留下来", () => {
    const env = shellInitEnv({
      strategy: "zdotdir",
      dirs,
      env: { HOME: "/home/u", ZDOTDIR: "/home/u/.config/zsh" },
      sidecarDirs,
      delimiter: ":",
    });
    assert.equal(env.ZDOTDIR, dirs.zshDir);
    // 用户自己设了 ZDOTDIR 时不能想当然回落 $HOME，否则吞掉他们的配置。
    assert.equal(env[USER_ZDOTDIR_ENV], "/home/u/.config/zsh");
    assert.equal(env[SIDECAR_PATH_ENV], "/sidecars/python/bin:/sidecars/node/bin");
  });

  it("zdotdir：用户没设 ZDOTDIR 时回落到 HOME", () => {
    const env = shellInitEnv({
      strategy: "zdotdir",
      dirs,
      env: { HOME: "/home/u" },
      sidecarDirs,
      delimiter: ":",
    });
    assert.equal(env[USER_ZDOTDIR_ENV], "/home/u");
  });

  it("bash-wrapper：交出 wrapper 路径与真实 HOME，不动 ZDOTDIR", () => {
    const env = shellInitEnv({
      strategy: "bash-wrapper",
      dirs,
      env: { HOME: "/home/u" },
      sidecarDirs,
      delimiter: ":",
    });
    assert.equal(env[BASH_WRAPPER_ENV], dirs.bashWrapper);
    assert.equal(env[USER_HOME_ENV], "/home/u");
    assert.equal(env.ZDOTDIR, undefined);
  });

  it("none / 无 sidecar / 目录没写成功 → 什么都不设（退化成旧行为，而不是报错）", () => {
    const base = { dirs, env: { HOME: "/home/u" }, sidecarDirs, delimiter: ":" };
    assert.deepEqual(shellInitEnv({ ...base, strategy: "none" }), {});
    assert.deepEqual(shellInitEnv({ ...base, strategy: "zdotdir", sidecarDirs: [] }), {});
    assert.deepEqual(shellInitEnv({ ...base, strategy: "zdotdir", dirs: null }), {});
  });
});

describe("ensureShellInitDir", () => {
  it("幂等：重复调用得到同一组路径", async () => {
    const again = await ensureShellInitDir({ userDataDir: tempRoot });
    assert.deepEqual(again, dirs);
  });

  it("托管 zsh 文件先 source 用户配置，再 prepend —— 顺序反了整个方案就失效", async () => {
    const zshrc = await readFile(path.join(dirs.zshDir, ".zshrc"), "utf8");
    const sourceAt = zshrc.indexOf(`${USER_ZDOTDIR_ENV}}/.zshrc`);
    const prependAt = zshrc.indexOf(SIDECAR_PATH_ENV + "}");
    assert.ok(sourceAt > 0, "应 source 用户的 .zshrc");
    assert.ok(prependAt > sourceAt, "prepend 必须在 source 用户配置之后");
  });

  it("只有 .zshrc 做 prepend —— 它是 OpenCode 在 cd+eval 前显式 source 的最后一个文件", async () => {
    for (const name of [".zshenv", ".zprofile", ".zlogin"]) {
      const body = await readFile(path.join(dirs.zshDir, name), "utf8");
      assert.ok(!body.includes("export PATH="), `${name} 不应改 PATH`);
    }
  });

  it("bash wrapper 可执行且 exec 真实 bash", async () => {
    const wrapper = await readFile(dirs.bashWrapper, "utf8");
    assert.match(wrapper, /exec \/bin\/bash "\$@"/);
    const { mode } = await import("node:fs").then((m) => m.promises.stat(dirs.bashWrapper));
    assert.equal(mode & 0o111, 0o111, "wrapper 必须对所有人可执行");
  });
});

// 下面两个用例跑真实 shell。它们是本方案唯一能证伪的地方：机制成不成立取决于
// zsh/bash 的初始化顺序，而不是我们的字符串拼接。缺对应 shell 时跳过。
const hasZsh = process.platform !== "win32" && existsSync("/bin/zsh");
const hasBash = process.platform !== "win32" && existsSync("/bin/bash");

describe("真实 shell 集成", { skip: process.platform === "win32" ? "POSIX only" : false }, () => {
  it("bash：命令工具直接 spawn shell 时也加载预置 PATH，保留 HOME、工作目录和退出码", { skip: !hasBash }, async (t) => {
    for (const mode of ["packaged", "dev"]) {
      const userHome = await mkdtemp(path.join(tempRoot, `${mode}-home-`));
      t.after(() => rm(userHome, { recursive: true, force: true }));
      await writeFile(path.join(userHome, ".bashrc"),
        'export MW_USER_RC=yes\nexport MW_RC_HOME="$HOME"\nexport PATH="/usr/bin:$PATH"\n');
      const env = { ...process.env, HOME: userHome, MOBILEWORK_DEV_MODE: mode === "dev" ? "1" : "0" };
      Object.assign(env, shellInitEnv({ strategy: "bash-wrapper", dirs, env, sidecarDirs: ["/mw/sidecar"] }));
      // 复刻随包引擎命令工具的 spawn(command, { shell })，它不会显式 source ~/.bashrc。
      const result = spawnSync('printf "%s\\n" "${PATH%%:*}" "$MW_USER_RC" "$MW_RC_HOME" "$HOME" "$PWD"; exit 23', {
        shell: dirs.bashWrapper, env, cwd: userHome, encoding: "utf8",
      });
      assert.equal(result.status, 23, result.stderr);
      assert.deepEqual(result.stdout.trim().split("\n"), ["/mw/sidecar", "yes", userHome, userHome, userHome]);
      const args = spawnSync(dirs.bashWrapper, ["-c", 'printf "%s\\n" "$0" "$1"', "command-name", "quoted argument"], {
        env, encoding: "utf8",
      });
      assert.equal(args.status, 0, args.stderr);
      assert.equal(args.stdout, "command-name\nquoted argument\n");
    }
  });

  it("zsh：login shell 下预置目录仍在最前，且用户配置照常生效", { skip: !hasZsh }, async () => {
    const userHome = await mkdtemp(path.join(os.tmpdir(), "mw-user-zdot-"));
    await import("node:fs").then((m) =>
      m.promises.writeFile(
        path.join(userHome, ".zshrc"),
        // 模拟 brew/nvm：用户 rc 把系统目录抢到最前
        'export MW_USER_RC=yes\nexport PATH="/usr/bin:$PATH"\n',
        "utf8",
      ),
    );
    // 复刻 OpenCode 的调用形状（zsh -l -c <script> opencode <cwd>），含它自己的两次 source。
    const script = `
      [[ -f "\${ZDOTDIR:-$HOME}/.zshrc" ]] && source "\${ZDOTDIR:-$HOME}/.zshrc" >/dev/null 2>&1
      [[ -f "\${ZDOTDIR:-$HOME}/.zshrc" ]] && source "\${ZDOTDIR:-$HOME}/.zshrc" >/dev/null 2>&1
      cd -- "$1"
      print -r -- "\${MW_USER_RC}|$(pwd)|\${PATH}"
    `;
    const { stdout } = await run(
      "/bin/zsh",
      ["-l", "-c", script, "opencode", os.tmpdir()],
      {
        env: {
          ...process.env,
          HOME: userHome,
          ZDOTDIR: dirs.zshDir,
          [USER_ZDOTDIR_ENV]: userHome,
          [SIDECAR_PATH_ENV]: "/mw/sidecar",
        },
      },
    );
    const [userRc, cwd, pathValue] = stdout.trim().split("|");
    const entries = pathValue.split(":");
    assert.equal(entries[0], "/mw/sidecar", "预置目录必须排在 PATH 最前");
    assert.equal(userRc, "yes", "用户的 .zshrc 必须仍然生效");
    // zsh 的 pwd 返回逻辑路径，与 os.tmpdir() 一致（macOS 上 /var 是 /private/var 的符号链接，
    // 用 realpath 比会假失败）。
    assert.equal(cwd, os.tmpdir(), "OpenCode 传的工作目录仍要生效");
    assert.equal(
      entries.filter((entry) => entry === "/mw/sidecar").length,
      1,
      "重复 source 不应让 PATH 堆积",
    );
    await rm(userHome, { recursive: true, force: true });
  });

  it("bash：经 wrapper 后预置目录在最前，用户 rc 生效且 HOME 是真实的", { skip: !hasBash }, async () => {
    const userHome = await mkdtemp(path.join(os.tmpdir(), "mw-user-bash-"));
    const fs = await import("node:fs");
    await fs.promises.writeFile(
      path.join(userHome, ".bashrc"),
      'export MW_USER_RC=yes\nexport MW_RC_HOME="$HOME"\nexport PATH="/usr/bin:$PATH"\n',
      "utf8",
    );
    const script = `
      [[ -f ~/.bashrc ]] && source ~/.bashrc >/dev/null 2>&1
      cd -- "$1"
      echo "\${PATH%%:*}|\${MW_USER_RC}|\${MW_RC_HOME}|$HOME"
    `;
    const { stdout } = await run(
      dirs.bashWrapper,
      ["-l", "-c", script, "opencode", os.tmpdir()],
      {
        env: {
          ...process.env,
          HOME: userHome,
          [USER_HOME_ENV]: userHome,
          [SIDECAR_PATH_ENV]: "/mw/sidecar",
        },
      },
    );
    const [first, userRc, rcHome, cmdHome] = stdout.trim().split("|");
    assert.equal(first, "/mw/sidecar", "预置目录必须排在 PATH 最前");
    assert.equal(userRc, "yes", "用户的 .bashrc 必须仍然生效");
    // HOME 只在 wrapper→托管 rc 之间被临时改写，用户 rc 与命令都必须看到真实 HOME。
    assert.equal(rcHome, userHome, "用户 rc 里的 $HOME 必须是真实 HOME");
    assert.equal(cmdHome, userHome, "命令看到的 $HOME 必须是真实 HOME");
    await rm(userHome, { recursive: true, force: true });
  });
});
