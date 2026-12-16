// 直接消费当前 mobile-coder 已安装的依赖，不再为工作区单独下载旧引擎插件。
import { resolve } from "node:path";
import { preparePluginRuntimeSeed } from "./plugin-seed-runtime.mjs";

const args = process.argv.slice(2);
function readArg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
    || (index >= 0 ? args[index + 1] : "") || fallback;
}
const outDir = resolve(readArg("outdir", resolve(import.meta.dirname, "../resources/opencode-plugin-seed")));
const runtimeDir = resolve(readArg("runtime-dir", resolve(import.meta.dirname, "../../../vendor/mobile-coder-runtime")));
const force = args.includes("--force") || process.env.MOBILEWORK_PLUGIN_SEED_FORCE === "1";
const result = await preparePluginRuntimeSeed({ runtimeDir, outDir, force });
console.log(`[plugin-seed] ${result.changed ? "prepared" : "up-to-date"} ${result.stamp}, zod@${result.version} → ${outDir}`);
