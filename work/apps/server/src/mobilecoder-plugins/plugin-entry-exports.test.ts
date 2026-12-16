/**
 * 插件入口 export 契约守护。
 *
 * opencode v1.16.2 的 legacy 插件加载器（引擎侧 `getLegacyPlugins`）把插件入口模块
 * 命名空间里的**每个 export 都当插件入口**：
 *
 * - 非函数 export 直接 throw `Plugin export is not a function`，且整个模块的插件
 *   （含真正的 default）都不会被加载——mobilework-expert-manager 曾因此整体失效；
 * - 多余的函数 export 会被拿 `PluginInput` 当参数误调——mobilework-result-file 的
 *   `registerResultFiles` 曾因此在每个实例启动时执行 `mkdir '/.mobilework'`（EROFS）。
 *
 * 因此入口文件只允许导出插件函数本身；`export const X` 与 `export default X` 指向
 * 同一引用是允许的（加载器按引用去重）。helper / 工厂 / schema 一律放同目录的
 * `*-core.ts` 等兄弟模块，不得在入口 re-export。
 *
 * 入口列表从 package.json 的 build 脚本解析（单一事实源），新增入口自动纳入守护。
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

function pluginEntries(): string[] {
  const pkg: { scripts?: { build?: string } } = JSON.parse(
    readFileSync(join(import.meta.dir, "../../package.json"), "utf8"),
  );
  const build = pkg.scripts?.build ?? "";
  const entries = Array.from(
    build.matchAll(/src\/mobilecoder-plugins\/[\w-]+\.ts/g),
    (match) => match[0],
  );
  if (entries.length === 0) {
    throw new Error("未能从 package.json 的 build 脚本解析出插件入口列表");
  }
  return [...new Set(entries)];
}

for (const entry of pluginEntries()) {
  test(`${entry} 只导出插件函数本身`, async () => {
    const mod: Record<string, unknown> = await import(`./${basename(entry, ".ts")}.js`);
    const distinct = [...new Set(Object.values(mod))];
    expect(distinct.length).toBe(1);
    expect(typeof distinct[0]).toBe("function");
  });
}
