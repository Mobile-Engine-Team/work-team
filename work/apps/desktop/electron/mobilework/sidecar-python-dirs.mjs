import path from "node:path";

/**
 * 预置 CPython 里**需要进 PATH 的目录**，按平台不同。
 *
 * 抽成纯函数是为了可测：原先它是 runtime.mjs 里一行内联三元表达式，而 runtime.mjs
 * 需要 electron 运行时，单测起不来 —— 于是「Windows 少加了一个目录」这种错没有任何
 * 用例挡得住（实际就漏了 `Scripts`，裸 pip 因此落到用户系统的 pip）。
 *
 * 两个平台的布局本就不同，不是可以合并的：
 *
 *   unix    python/bin/      python3 与 pip 并排
 *   windows python\          python.exe
 *           python\Scripts\  **出厂时是空的**（只有一个 .empty 占位）
 *
 * ⚠️ 别把 `Scripts\` 当成 pip 的所在地 —— python-build-standalone 的 Windows 包
 * **不生成 pip console script**（实测该目录只有 .empty）。裸 `pip` 靠 sidecars 根的
 * `pip.cmd` / `pip3.cmd` 转发器解决（走 `python -m pip`，见 prepare-sidecar.mjs）。
 *
 * 那为什么还要把 `Scripts\` 加进 PATH：**用户 pip install 出来的 console script 会装到
 * 这里**（pytest / black / 任何带入口点的包）。不加的话，装完了命令仍然不可用。
 * 出厂空目录不影响 —— enrichedPath 会去重，空目录在 PATH 里无害。
 *
 * 调用方（enrichedPath）会用 isDirectory 过滤掉不存在的目录，所以这里只按平台给出
 * 应有的布局，不做存在性判断。
 *
 * @param {string} sidecarRoot sidecars 根目录
 * @param {NodeJS.Platform} [platform]
 * @returns {string[]} 需要 prepend 到 PATH 的目录，顺序即优先级
 */
export function pythonPathDirsForSidecarRoot(sidecarRoot, platform = process.platform) {
  const pythonRoot = path.join(sidecarRoot, "python");
  if (platform === "win32") {
    return [pythonRoot, path.join(pythonRoot, "Scripts")];
  }
  return [path.join(pythonRoot, "bin")];
}
