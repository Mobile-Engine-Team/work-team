import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const LAYOUT = "mobile-coder-native-zod-1";
const MARKER = ".mobilework-plugin-seed-version";

async function insideRuntime(file, root) {
  const resolved = await realpath(file);
  const path = relative(root, resolved);
  if (isAbsolute(path) || path.split(/[\\/]/)[0] === "..") throw new Error(`运行依赖越出当前引擎安装目录：${file}`);
  return resolved;
}

async function hashFiles(directory, hash, prefix = "") {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const source = join(directory, entry.name);
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) await hashFiles(source, hash, `${name}/`);
    else if (entry.isFile()) hash.update(name).update("\0").update(await readFile(source)).update("\0");
    else throw new Error(`预置原包不能包含符号链接或特殊文件：${source}`);
  }
}

/** 唯一来源是当前引擎实际解析的完整 zod；插件接口由引擎自身提供。 */
export async function preparePluginRuntimeSeed({ runtimeDir, outDir, force = false }) {
  const root = await realpath(resolve(runtimeDir));
  const engineFile = await insideRuntime(join(root, "node_modules/@mobile-coder/engine/package.json"), root);
  const engine = JSON.parse(await readFile(engineFile, "utf8"));
  const zodFile = await insideRuntime(createRequire(engineFile).resolve("zod/package.json"), root);
  const zod = JSON.parse(await readFile(zodFile, "utf8"));
  if (engine.name !== "@mobile-coder/engine" || zod.name !== "zod" || zod.version !== engine.dependencies?.zod) {
    throw new Error("预置 zod 必须与当前引擎声明的固定版本一致");
  }
  if (Object.keys(zod.dependencies ?? {}).length || Object.keys(zod.optionalDependencies ?? {}).length) {
    throw new Error("zod 新增运行依赖，请重新审计离线预置");
  }
  const source = dirname(zodFile);
  const hash = createHash("sha256").update(engine.version).update("\0");
  await hashFiles(source, hash);
  const stamp = `${LAYOUT}:${hash.digest("hex")}`;
  const target = resolve(outDir);
  const marker = await readFile(join(target, MARKER), "utf8").catch(error => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  if (!force && marker.trim() === stamp) return { changed: false, stamp, version: zod.version };

  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), ".plugin-seed-build-"));
  const backup = `${staging}.previous`;
  let moved = false;
  try {
    await cp(source, join(staging, "node_modules/zod"), { recursive: true, dereference: true });
    await writeFile(join(staging, "package.json"), JSON.stringify({
      name: "mobilework-plugin-runtime-seed", private: true, dependencies: { zod: zod.version },
    }, null, 2) + "\n");
    await writeFile(join(staging, MARKER), `${stamp}\n`);
    if (existsSync(target)) { await rename(target, backup); moved = true; }
    try { await rename(staging, target); }
    catch (error) { if (moved) await rename(backup, target); moved = false; throw error; }
    if (moved) await rm(backup, { recursive: true, force: true });
    return { changed: true, stamp, version: zod.version };
  } finally { await rm(staging, { recursive: true, force: true }); }
}
