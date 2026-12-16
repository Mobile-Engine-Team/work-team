/**
 * 随包 workspace 包的运行时依赖校验（electron-build 打包前执行）。
 *
 * 背景：内嵌 server 与主进程裸 import 的 workspace 包（@mobilework/* / @openwork/*）由
 * materializeWorkspacePackage 物化为实体目录随包，副本只含 package.json 的 files（src/dist…），
 * **不含它自己的 node_modules**。asar 内 dist/*.js 的裸 import 只会 walk-up 到 asar 根
 * node_modules，因此这些包的第三方运行时依赖必须同时是 @mobilework/desktop 的 dependencies，
 * electron-builder 才会把它打进去；漏了就在用户启动时报 ERR_MODULE_NOT_FOUND。
 *
 * workspace:* 依赖本身也是随包 workspace 包（在同一清单里校验），不要求重复声明第三方依赖之外的内容。
 */

/** 随包物化的 workspace 包清单（electron-build 物化循环与本校验共用的唯一来源）。 */
export const MATERIALIZED_WORKSPACE_PACKAGES = [
  { scope: "@openwork", name: "builtin-tool-policy", dir: "builtin-tool-policy" },
  { scope: "@openwork", name: "maf-shield", dir: "maf-shield" },
  { scope: "@openwork", name: "mobilework-auth", dir: "mobilework-auth" },
  { scope: "@openwork", name: "mobilework-paths", dir: "mobilework-paths" },
  { scope: "@openwork", name: "types", dir: "types" },
];

/**
 * 找出随包 workspace 包里未在 desktop 依赖中声明的第三方运行时依赖。
 *
 * @param {{ desktopDependencies: Record<string, string>, packages: Array<{ name: string, dependencies?: Record<string, string> }> }} input
 * @returns {Array<{ packageName: string, dependency: string }>}
 */
export function findMissingWorkspaceRuntimeDeps({ desktopDependencies, packages }) {
  const declared = new Set(Object.keys(desktopDependencies));
  const missing = [];
  for (const pkg of packages) {
    for (const [dependency, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (String(spec).startsWith("workspace:")) continue;
      if (!declared.has(dependency)) missing.push({ packageName: pkg.name, dependency });
    }
  }
  return missing;
}
