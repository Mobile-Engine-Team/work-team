import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { pythonPathDirsForSidecarRoot } from "./sidecar-python-dirs.mjs";

/**
 * 预置 CPython 的 PATH 目录。
 *
 * 注意 Windows 的 `Scripts\` **出厂是空的**（python-build-standalone 不生成 pip
 * console script）—— 裸 pip 靠 sidecars 根的 pip.cmd 转发器解决，不靠这个目录。
 * 加它是为了让**用户 pip install 出来的** console script（pytest / black 等）可用。
 */
describe("pythonPathDirsForSidecarRoot", () => {
  const root = path.join("/opt", "app", "sidecars");

  it("unix 只需 python/bin —— python 与 pip 在同一目录", () => {
    /** @type {NodeJS.Platform[]} */
    const unixPlatforms = ["darwin", "linux"];
    for (const platform of unixPlatforms) {
      assert.deepEqual(
        pythonPathDirsForSidecarRoot(root, platform),
        [path.join(root, "python", "bin")],
      );
    }
  });

  it("windows 必须同时加 python\\ 与 python\\Scripts\\", () => {
    assert.deepEqual(
      pythonPathDirsForSidecarRoot(root, "win32"),
      [path.join(root, "python"), path.join(root, "python", "Scripts")],
    );
  });

  it("windows 的 Scripts 目录要在 PATH 里 —— 用户装的 console script 落在那", () => {
    const dirs = pythonPathDirsForSidecarRoot(root, "win32");
    assert.ok(
      dirs.includes(path.join(root, "python", "Scripts")),
      "用户 pip install 的 console script（pytest 等）装进 python\\Scripts\\；"
        + "不加这个目录，装完了命令仍然不可用。"
        + "注意：pip 自身不在这里，出厂时该目录是空的，裸 pip 靠 sidecars 根的 pip.cmd。",
    );
  });

  it("不做存在性判断 —— 过滤交给调用方的 enrichedPath(isDirectory)", () => {
    // 传一个绝不存在的根，仍应按平台给出应有布局；否则 runtime 侧就无法区分
    // 「这个平台不需要该目录」与「该目录这次没装出来」。
    const missing = path.join("/nope", "sidecars");
    assert.equal(pythonPathDirsForSidecarRoot(missing, "win32").length, 2);
    assert.equal(pythonPathDirsForSidecarRoot(missing, "darwin").length, 1);
  });
});
