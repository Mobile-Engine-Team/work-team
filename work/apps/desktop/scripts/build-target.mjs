// 发布入口传入显式目标；没有目标参数时才沿用 electron-builder 的宿主默认值。
export function resolveBuildTarget(args, { platform = process.platform, arch = process.arch } = {}) {
  const platforms = new Set();
  const arches = new Set();
  for (const [index, arg] of args.entries()) {
    const flag = arg.split("=", 1)[0];
    const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[index + 1];
    if (flag === "--platform") {
      if (!value || value.startsWith("-")) throw new Error("Missing build platform");
      platforms.add(({ win: "win32", windows: "win32", mac: "darwin", macos: "darwin" })[value] ?? value);
    }
    if (flag === "--arch") {
      if (!value || value.startsWith("-")) throw new Error("Missing build architecture");
      arches.add(value);
    }
    if (["--linux", "-l"].includes(flag)) platforms.add("linux");
    if (["--win", "--windows", "-w"].includes(flag)) platforms.add("win32");
    if (["--mac", "--macos", "-m"].includes(flag)) platforms.add("darwin");
    if (["--x64", "--ia32", "--arm64", "--armv7l", "--universal"].includes(flag)) arches.add(flag.slice(2));
  }
  if (platforms.size > 1 || arches.size > 1) throw new Error("Desktop packaging requires one platform and architecture per invocation; run each target separately");
  return { platform: platforms.size ? [...platforms][0] : platform, arch: arches.size ? [...arches][0] : arch };
}
