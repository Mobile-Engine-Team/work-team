import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { mobileworkRoot } from "@openwork/mobilework-paths";

const STAMP_FILE = ".packaged-plugins-stamp.json";

type MirrorStamp = {
  sourceRoot: string;
  fingerprint: string;
};

let destRootForTests: string | null = null;
let mirroredRootCache: { sourceRoot: string; fingerprint: string; destRoot: string } | null = null;

/** 测试注入镜像目录。传 null 恢复默认 `~/.mobilework/mobilecoder-plugins`。 */
export function setPackagedPluginMirrorDestForTests(destRoot: string | null): void {
  destRootForTests = destRoot;
  mirroredRootCache = null;
}

export function isWindowsProgramFilesPath(filePath: string, platform = process.platform): boolean {
  return platform === "win32" && /[/\\]program files[/\\]/i.test(filePath);
}

/**
 * 临时绕过：天擎等安全软件会让 opencode.exe 读取
 * `Program Files\\...\\mobilecoder-plugins\\*.js` 时返回 EPERM，插件钩子不跑，
 * 技能校验因此 502，prompt 不会转发。把同一目录拷到用户目录后引擎可以读。
 * 非 Windows、或不在 Program Files 下，原样返回。拷贝失败也原样返回。
 */
export function mirroredPackagedPluginPath(sourceFile: string, platform = process.platform): string {
  if (!isWindowsProgramFilesPath(sourceFile, platform)) return sourceFile;
  const sourceRoot = dirname(sourceFile);
  const destRoot = ensureMirroredPluginRoot(sourceRoot);
  if (destRoot === sourceRoot) return sourceFile;
  return join(destRoot, basename(sourceFile));
}

function ensureMirroredPluginRoot(sourceRoot: string): string {
  let fingerprint = "";
  try {
    fingerprint = pluginTreeFingerprint(sourceRoot);
  } catch (error) {
    console.warn(`[mobilecoder-plugins] skip Program Files mirror, cannot read ${sourceRoot}: ${errorText(error)}`);
    return sourceRoot;
  }
  if (
    mirroredRootCache
    && mirroredRootCache.sourceRoot === sourceRoot
    && mirroredRootCache.fingerprint === fingerprint
  ) {
    return mirroredRootCache.destRoot;
  }

  const destRoot = destRootForTests ?? join(mobileworkRoot(), "mobilecoder-plugins");
  const stampPath = join(destRoot, STAMP_FILE);
  if (readStamp(stampPath)?.fingerprint === fingerprint && readStamp(stampPath)?.sourceRoot === sourceRoot) {
    mirroredRootCache = { sourceRoot, fingerprint, destRoot };
    return destRoot;
  }

  try {
    rmSync(destRoot, { recursive: true, force: true });
    mkdirSync(destRoot, { recursive: true });
    cpSync(sourceRoot, destRoot, { recursive: true, force: true });
    const stamp: MirrorStamp = { sourceRoot, fingerprint };
    writeFileSync(stampPath, JSON.stringify(stamp), "utf8");
  } catch (error) {
    console.warn(`[mobilecoder-plugins] Program Files mirror failed, keeping install path: ${errorText(error)}`);
    return sourceRoot;
  }
  mirroredRootCache = { sourceRoot, fingerprint, destRoot };
  console.warn(`[mobilecoder-plugins] mirrored Program Files plugins to ${destRoot}`);
  return destRoot;
}

function pluginTreeFingerprint(root: string): string {
  return listFiles(root)
    .map((file) => {
      const info = statSync(file);
      return `${relative(root, file)}:${info.size}:${info.mtimeMs}`;
    })
    .join("\n");
}

function listFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === STAMP_FILE) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) visit(full);
      else files.push(full);
    }
  };
  visit(root);
  return files.sort();
}

function readStamp(stampPath: string): MirrorStamp | null {
  if (!existsSync(stampPath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(stampPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const sourceRoot = "sourceRoot" in parsed && typeof parsed.sourceRoot === "string" ? parsed.sourceRoot : "";
    const fingerprint = "fingerprint" in parsed && typeof parsed.fingerprint === "string" ? parsed.fingerprint : "";
    if (!sourceRoot || !fingerprint) return null;
    return { sourceRoot, fingerprint };
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
