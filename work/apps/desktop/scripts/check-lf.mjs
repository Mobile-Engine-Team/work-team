#!/usr/bin/env node
/**
 * 换行符守卫：打包与安装脚本必须是 LF（Unix 换行）。
 *
 * 背景（2026-10-15）：deb 的 preinst / postrm 由仓库脚本生成，脚本里只要带 CRLF，
 * 装出来的包首行就变成 `#!/bin/bash\r`，dpkg 找不到解释器，安装与升级直接失败。
 * 仓库里另有与打包无关的存量 CRLF 文件，归一它们属于独立迁移，不在本守卫范围内：
 * 默认只扫 apps/desktop/{scripts,electron,build} 与 electron-builder.yml，
 * 全仓扫描要显式加 `--all`。`--fix` 就地改成 LF。
 *
 * 用法（仓库根按脚本位置解析，不取 cwd）：
 *   node apps/desktop/scripts/check-lf.mjs                 检查打包/安装脚本范围（有违规 → 退出码 1）
 *   node apps/desktop/scripts/check-lf.mjs --all           改扫全仓库（存量清理用，默认不接）
 *   node apps/desktop/scripts/check-lf.mjs --fix           就地转换为 LF
 *   node apps/desktop/scripts/check-lf.mjs --json          机器可读输出
 *   node apps/desktop/scripts/check-lf.mjs --staged        只检查 git 暂存区的文本文件
 *
 * 排除：.git、node_modules、dist、build 产物目录、按扩展名判定的二进制文件，
 *       以及 HASH_PINNED（哈希固定的供应树）与 BUILD_OUTPUT（gitignored 构建产物树）两处路径级例外。
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, extname, basename, sep, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const SELF = fileURLToPath(import.meta.url);
// 仓库根按脚本位置解析，不取 cwd：`pnpm --filter @mobilework/desktop verify:lf` 与打包入口
// 都会以 apps/desktop 为 cwd 调用，取 cwd 会把「全仓库扫描」静默缩成只扫本包。
const ROOT = resolve(dirname(SELF), "../../..");
// 提示里的命令按当前 cwd 相对化，从任何位置都能直接粘贴执行。
const SELF_REL = relative(process.cwd(), SELF).split(sep).join("/") || "apps/desktop/scripts/check-lf.mjs";
const args = new Set(process.argv.slice(2));
const FIX = args.has("--fix");
const JSON_OUT = args.has("--json");
const STAGED = args.has("--staged");
const ALL = args.has("--all");

// 默认范围：会进安装包、deb 控制脚本与 systemd unit 的脚本与打包配置。
// 仓库其余文件的换行符沿用原有规则，不做全仓强制（存量 CRLF 另有 700+ 文件，属独立迁移）。
const SCOPE_DIRS = ["apps/desktop/scripts", "apps/desktop/electron", "apps/desktop/build"];
const SCOPE_FILES = ["apps/desktop/electron-builder.yml"];

// Windows 专用文件保留 CRLF：cmd.exe 对批处理的换行符敏感。
const KEEP_CRLF = new Set([".bat", ".cmd"]);

const TEXT_EXT = new Set([
  ".sh", ".bash", ".mjs", ".cjs", ".js", ".jsx", ".ts", ".tsx", ".json", ".json5",
  ".yml", ".yaml", ".toml", ".ini", ".conf", ".env", ".md", ".mdx", ".txt", ".html",
  ".css", ".scss", ".sql", ".py", ".rb", ".pl", ".ps1", ".gitattributes", ".gitignore",
  ".service", ".desktop", ".rules", ".list", ".patch", ".template", ".cfg", ".properties",
]);
const TEXT_NAME = new Set([
  "Dockerfile", "Makefile", "LICENSE", "NOTICE", "AGENTS.md", "CLAUDE.md",
  ".gitattributes", ".gitignore", ".npmrc", ".env", ".editorconfig",
]);
const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "out", "build-output", ".turbo", ".cache",
  "coverage", "release", "dist-electron", "venv", ".venv", "__pycache__",
]);

// 固定哈希资源树：这些目录里的文件字节数与清单里的哈希绑定（判为 CRLF 也不能改），
// 换行符要改必须连同清单哈希一起重算，属于独立的迁移动作，这里一律跳过。
// **只排除下面这几棵树，别处不豁免**：前缀按仓库根算死在 apps/desktop 下，
// 不用「路径里出现 experts/ 段」这种宽松写法——渲染层的 apps/app/src/react-app/domains/experts
// 目录名同样带 experts，宽松写法会把整棵源码树静默放过（2026-10-15 实测漏掉 20 个 CRLF 文件）。
const HASH_PINNED = [
  /(^|\/)apps\/desktop\/experts\//,
  /(^|\/)apps\/desktop\/resources\/presets\//,
];

// 构建产物树：gitignored、由 prepare-sidecar.mjs 每次重新生成（python/node/libreoffice 等），
// 里面的 CRLF 来自上游 vendored 包（olefile/lxml 等自带 CRLF 的说明文件），改了下次准备还会回来，
// 且与「生成 deb control 脚本」这条被守的链路无关，故整棵跳过。
const BUILD_OUTPUT = [
  /(^|\/)apps\/desktop\/resources\/sidecars\//,
];

function isTextFile(path) {
  const name = basename(path);
  const ext = extname(path).toLowerCase();
  if (TEXT_NAME.has(name)) return true;
  if (KEEP_CRLF.has(ext)) return false;
  return TEXT_EXT.has(ext);
}

const skippedPinnedDirs = [];
function walk(dir, files = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const posix = full.split(sep).join("/");
      if (HASH_PINNED.some((re) => re.test(posix)) || BUILD_OUTPUT.some((re) => re.test(posix))) {
        skippedPinnedDirs.push(posix.slice(ROOT.length + 1));
        continue;
      }
      walk(full, files);
    } else if (entry.isFile() && isTextFile(full)) {
      files.push(full);
    }
  }
  return files;
}

function stagedFiles() {
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((p) => join(ROOT, p))
    .filter((p) => isTextFile(p));
}

const scopeRoots = ALL ? [ROOT] : SCOPE_DIRS.map((dir) => join(ROOT, dir));
const targets = STAGED
  ? stagedFiles()
  : [...scopeRoots.flatMap((dir) => walk(dir)), ...(ALL ? [] : SCOPE_FILES.map((f) => join(ROOT, f)).filter((f) => isTextFile(f)))];
const bad = [];
for (const file of targets) {
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (!content.includes("\r\n")) continue;
  const count = (content.match(/\r\n/g) ?? []).length;
  if (FIX) {
    writeFileSync(file, content.replace(/\r\n/g, "\n"), "utf8");
  }
  bad.push({ file: file.slice(ROOT.length + 1).split(sep).join("/"), crlfLines: count });
}

if (JSON_OUT) {
  console.log(
    JSON.stringify({ scanned: targets.length, fixed: FIX ? bad.length : 0, skippedPinnedDirs, violations: bad }, null, 2),
  );
} else if (bad.length === 0) {
  console.log(`换行符检查通过：扫描 ${targets.length} 个文本文件，未发现 CRLF${skippedPinnedDirs.length ? `（另跳过固定哈希资源树 ${skippedPinnedDirs.length} 个目录：${skippedPinnedDirs.join("、")}）` : ""}。`);
} else {
  const head = bad.slice(0, 30).map((b) => `  ${b.file}（${b.crlfLines} 行）`).join("\n");
  console.log(
    FIX
      ? `换行符已修正：${bad.length} 个文件改成 LF（共扫描 ${targets.length} 个）。`
      : `发现 ${bad.length} 个文件带 CRLF（共扫描 ${targets.length} 个）：\n${head}\n` +
        (bad.length > 30 ? `  …… 其余 ${bad.length - 30} 个省略\n` : "") +
        `改法：node ${SELF_REL} --fix`,
  );
}
if (bad.length > 0 && !FIX) process.exit(1);
