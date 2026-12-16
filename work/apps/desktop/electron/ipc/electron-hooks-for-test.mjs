// node:test 下把 "electron" 重定向到 electron-stub-for-test.mjs。
// 背景：system-cases.mjs 等模块用顶层 ESM 命名导入 electron，而 electron 的 CJS
// 入口（module.exports = 二进制路径字符串）没有可静态分析的命名导出，Module._load
// 拦截对此无效（oidc-cancel.test.mjs 的模式只覆盖 createRequire 懒加载的模块）。
// 用法（必须在 import 被测模块之前）：
//   import { register } from "node:module";
//   register("./electron-hooks-for-test.mjs", import.meta.url);
export async function resolve(specifier, context, next) {
  if (specifier === "electron") {
    return {
      url: new URL("./electron-stub-for-test.mjs", import.meta.url).href,
      shortCircuit: true,
    };
  }
  return next(specifier, context);
}
