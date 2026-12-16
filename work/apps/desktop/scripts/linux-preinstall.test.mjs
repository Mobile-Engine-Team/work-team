// 安装前清理脚本（deb preinst）的物化与行为用例。
//
// 覆盖两条不可回退的性质：
//   1) 物化：按环境写死安装目录，占位符必须全部替换（漏替换会让装机脚本行为不明）。
//   2) 环境隔离：prod 包只收 prod 安装目录下的进程，uat 包只收 uat 的。真实目录形如
//      /opt/CMCC/MobileWork 与 /opt/CMCC/MobileWork-UAT，所以前缀必须按"目录 + 斜杠"成立 ——
//      用例用两个并排的临时目录（其中一个名字带空格）复现这条边界。
//   同时覆盖安全阀：安装目录内 appCode 与包名不一致时跳过清理。
//
// 用 MW_PREINST_PS_FILE 注入进程清单、MW_PREINST_DRY_RUN 只演练不发信号，
// 因此用例不会真的结束任何进程。但也留了一条**对着真实 ps 清单**跑的用例：固定清单里
// 不会出现脚本自己的辅助进程，只有真机清单才会暴露"匹配逻辑把自己也算了进去"这类缺陷
// （2026-09-17 的 `awk -v prefix=` 就栽在这里：宽限期必然等满并误报未退出）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  LINUX_PREINSTALL_TEMPLATE,
  renderLinuxPreinstall,
} from "./linux-preinstall.mjs";

const require = createRequire(import.meta.url);
const { PROD_IDENTITY, UAT_IDENTITY } = require("../electron/app-identity.cjs");

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(SCRIPT_DIR, "..");
const TEMPLATE = readFileSync(path.join(DESKTOP_ROOT, LINUX_PREINSTALL_TEMPLATE), "utf8");

const BASH =
  spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout?.trim() ?? "";

/**
 * 造一套与真实布局同形的临时安装目录：
 *   <root>/MobileWork       （prod，供 prod 用例）
 *   <root>/MobileWork UAT   （uat，名字带空格，用于验证前缀隔离）
 * 每个目录都写入 resources/build-info.json，供脚本的 appCode 交叉校验使用。
 */
function makeInstallRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "mw-preinst-"));
  const dirs = {
    prod: path.join(root, "MobileWork"),
    uat: path.join(root, "MobileWork UAT"),
  };
  mkdirSync(path.join(dirs.prod, "resources", "sidecars"), { recursive: true });
  mkdirSync(path.join(dirs.uat, "resources", "sidecars"), { recursive: true });
  writeFileSync(
    path.join(dirs.prod, "resources", "build-info.json"),
    JSON.stringify({ appCode: PROD_IDENTITY.packageName }, null, 2),
    "utf8",
  );
  writeFileSync(
    path.join(dirs.uat, "resources", "build-info.json"),
    JSON.stringify({ appCode: UAT_IDENTITY.packageName }, null, 2),
    "utf8",
  );
  const fixture = [
    `  1001 ${dirs.prod}/mobilework`,
    `  1002 ${dirs.prod}/mobilework --type=renderer --app-path=${dirs.prod}/resources/app.asar`,
    `  1003 ${dirs.prod}/resources/sidecars/opencode-aarch64-unknown-linux-gnu serve --hostname 127.0.0.1`,
    `  1004 ${dirs.prod}/chrome_crashpad_handler --annotation=_version=2026.1.7-26`,
    `  2001 ${dirs.uat}/mobilework`,
    `  2002 ${dirs.uat}/resources/sidecars/opencode-aarch64-unknown-linux-gnu serve --hostname 127.0.0.1`,
    "  3001 /opt/Obsidian/obsidian",
    "  3002 /disk/work/client/apps/desktop/dist-electron/linux-unpacked/mobilework",
    "",
  ].join("\n");
  return { root, dirs, fixture };
}

/** 在演练模式下跑一段物化后的脚本。 */
function runDryScript(identity, installDir, fixture) {
  const scriptDir = mkdtempSync(path.join(tmpdir(), "mw-preinst-script-"));
  const scriptPath = path.join(scriptDir, "preinst.sh");
  const psFile = path.join(scriptDir, "ps.txt");
  writeFileSync(scriptPath, renderLinuxPreinstall(TEMPLATE, identity), "utf8");
  writeFileSync(psFile, fixture, "utf8");
  return spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      MW_PREINST_PS_FILE: psFile,
      MW_PREINST_INSTALL_DIR: installDir,
      MW_PREINST_DRY_RUN: "1",
    },
  });
}

/**
 * 读取真实 ps 清单（不注入 MW_PREINST_PS_FILE）跑一段物化后的脚本。
 * 演练模式保证即使匹配到进程也不会发出信号。安装目录路径只经环境变量传入，
 * 不会出现在脚本自身的命令行里，因此真实清单中不该有任何一条属于它。
 */
function runLiveScript(identity, installDir) {
  const scriptDir = mkdtempSync(path.join(tmpdir(), "mw-preinst-script-"));
  const scriptPath = path.join(scriptDir, "preinst.sh");
  writeFileSync(scriptPath, renderLinuxPreinstall(TEMPLATE, identity), "utf8");
  return spawnSync("bash", [scriptPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      MW_PREINST_INSTALL_DIR: installDir,
      MW_PREINST_DRY_RUN: "1",
    },
  });
}

describe("renderLinuxPreinstall", () => {
  it("prod 物化出 /opt/CMCC/MobileWork，且不残留占位符", () => {
    const out = renderLinuxPreinstall(TEMPLATE, PROD_IDENTITY);
    assert.match(out, /MW_INSTALL_DIR="\/opt\/CMCC\/MobileWork"/);
    assert.match(out, /MW_PACKAGE_NAME="mobilework-public"/);
    assert.doesNotMatch(out, /@MW_[A-Z_]+@/);
  });

  it("uat 物化出 /opt/CMCC/MobileWork-UAT，appCode 仍用内部包名", () => {
    const out = renderLinuxPreinstall(TEMPLATE, UAT_IDENTITY);
    assert.match(out, /MW_INSTALL_DIR="\/opt\/CMCC\/MobileWork-UAT"/);
    assert.match(out, /MW_PACKAGE_NAME="mobilework-public-uat"/);
    assert.doesNotMatch(out, /@MW_[A-Z_]+@/);
  });

  it("模板漏写占位符时直接报错，不产出半成品脚本", () => {
    assert.throws(
      () => renderLinuxPreinstall("#!/bin/bash\n@MW_UNKNOWN@\n", PROD_IDENTITY),
      /未替换的占位符/,
    );
  });
});

describe("preinst 环境隔离（bash 行为用例）", () => {
  it("prod 脚本只列 prod 目录下的进程，不碰带空格的 uat 目录与无关应用", {
    skip: BASH ? false : "bash 不可用",
  }, () => {
    const { root, dirs, fixture } = makeInstallRoot();
    try {
      const result = runDryScript(PROD_IDENTITY, dirs.prod, fixture);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /清理旧进程/);
      for (const pid of ["1001", "1002", "1003", "1004"]) {
        assert.match(result.stdout, new RegExp(`\\b${pid}\\b`), `应选中 prod 进程 ${pid}`);
      }
      for (const pid of ["2001", "2002", "3001", "3002"]) {
        assert.doesNotMatch(result.stdout, new RegExp(`\\b${pid}\\b`), `不应选中 ${pid}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uat 脚本只列 uat 目录下的进程", { skip: BASH ? false : "bash 不可用" }, () => {
    const { root, dirs, fixture } = makeInstallRoot();
    try {
      const result = runDryScript(UAT_IDENTITY, dirs.uat, fixture);
      assert.equal(result.status, 0, result.stderr);
      for (const pid of ["2001", "2002"]) {
        assert.match(result.stdout, new RegExp(`\\b${pid}\\b`), `应选中 uat 进程 ${pid}`);
      }
      for (const pid of ["1001", "1002", "1003", "1004", "3001", "3002"]) {
        assert.doesNotMatch(result.stdout, new RegExp(`\\b${pid}\\b`), `不应选中 ${pid}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("安装目录内应用标识与包名不一致时跳过清理", { skip: BASH ? false : "bash 不可用" }, () => {
    const { root, dirs, fixture } = makeInstallRoot();
    try {
      // 拿 prod 的脚本去指向 uat 的安装目录：appCode 为 mobilework-uat，与包名不符。
      const result = runDryScript(PROD_IDENTITY, dirs.uat, fixture);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /跳过清理/);
      for (const pid of ["1001", "1002", "2001", "2002"]) {
        assert.doesNotMatch(result.stdout, new RegExp(`\\b${pid}\\b`));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("对着真实 ps 清单跑：没有本目录的进程时不误报，更不进入强杀", {
    skip: BASH ? false : "bash 不可用",
  }, () => {
    const { root, dirs } = makeInstallRoot();
    try {
      const result = runLiveScript(PROD_IDENTITY, dirs.prod);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /没有本环境的旧进程需要清理/);
      // 若匹配逻辑把自身（awk 命令行里带着安装目录）也算进去，这里会变成"清理旧进程"。
      assert.doesNotMatch(result.stdout, /清理旧进程/);
      assert.doesNotMatch(result.stdout, /强制结束|仍有进程未退出/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
