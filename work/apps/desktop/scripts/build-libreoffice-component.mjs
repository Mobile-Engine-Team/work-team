#!/usr/bin/env node
/**
 * LibreOffice 组件包构建入口：准备随包工具树 → 打成单个可上传的归档（+ .meta）。
 * 安装包已不含 LibreOffice（见 EXTERNALIZED_SIDECAR_ARCHIVES），客户端按需下载本产物。
 *
 * 用法：node scripts/build-libreoffice-component.mjs [--outdir <dir>] [--force] [--no-prepare]
 */
import { spawnSync } from "node:child_process";
import { renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  archiveFileExtension,
  createSidecarArchives,
  removeBytecodeCaches,
  resolveArchiveFormat,
} from "../electron/mobilework/sidecar-archives.mjs";
import { prepareLibreofficeSidecar } from "./libreoffice-sidecar.mjs";
import { prepareSigningKeychain, signAppBundle } from "./libreoffice-sign.mjs";
import { notarizeAppBundle, resolveNotarizeCredentials } from "./libreoffice-notarize.mjs";
import { resolveTargetTriple } from "./target-triple.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");

function readArg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

// 与安装包同目录：组件包也是正规发布产出（见 electron-builder.yml 的 directories.output）。
const outDir = resolve(readArg("--outdir") ?? join(desktopRoot, "dist-electron"));
const force = process.argv.includes("--force");
const sidecarDir = join(desktopRoot, "resources", "sidecars");
const targetTriple = resolveTargetTriple();

const skipPrepare = process.argv.includes("--no-prepare");
let entry = "";
if (skipPrepare) {
  console.log("[libreoffice] 跳过准备，直接用现有工具树打包");
} else {
  console.log(`[libreoffice] 准备工具树（target=${targetTriple}）`);
  const prepared = prepareLibreofficeSidecar({ sidecarDir, force });
  if (!prepared.ok) {
    console.error(`[libreoffice] 工具树不可用：${prepared.entry} 不存在，无法打包`);
    process.exit(1);
  }
  entry = prepared.entry;
  console.log(`[libreoffice] 工具树就绪（${prepared.marker}）`);
}

// 签名必须在打包之前：归档里存的应是已签名的工具树。app 打包时由 electron-builder 完成，
// 组件包在其链路之外，故沿用同一套 env 判断（见 libreoffice-sign.mjs）在这里补上。
// 归档期不允许改动源树（会破坏签名封存），所以 __pycache__ 必须在这里、签名之前清掉。
removeBytecodeCaches(sidecarDir);

const appPath = join(sidecarDir, "libreoffice", "LibreOffice.app");
// 签名/公证与 app 打包同一个流程（能拿到凭据就签/就公证，拿不到就跳过并说明原因），不加额外开关：
//   - 签名：有 CSC_LINK → 自建临时钥匙串导入并签；没有 CSC_LINK → 用系统钥匙串里已有的身份
//   - 公证：MACOS_NOTARIZE=true 且 APPLE_* 凭据齐全 → notarytool 提交 + staple
if (process.argv.includes("--no-sign")) {
  console.log("[libreoffice] 跳过签名（--no-sign 显式指定）");
} else {
  const signing = prepareSigningKeychain();
  try {
    if (signing.identities.length === 0) {
      // 给了 CSC_LINK 却导不出身份 = 证书或密码有问题，必须失败：否则会产出"签名失效"的
      // 组件包（用户机上 soffice 起不来），而流水线还是绿的。没给 CSC_LINK 时保持原语义（只告警）。
      if (String(process.env.CSC_LINK ?? "").trim()) {
        console.error(`[libreoffice] CSC_LINK 已设置但没能得到签名身份：${signing.source}`);
        process.exit(1);
      }
      console.log(`[libreoffice] 不签名：${signing.source}`);
    } else {
      console.log(`[libreoffice] 签名 ${appPath}`);
      console.log(`  身份候选：${signing.identities.length} 个（${signing.source}）`);
      const signed = await signAppBundle({ appPath, identities: signing.identities });
      if (!signed.ok) {
        console.error(`[libreoffice] 签名失败：${signed.reason}`);
        process.exit(1);
      }
      console.log(
        `[libreoffice] 签名完成并校验通过（身份 ${signed.identity}，entitlements 保留：${signed.entitlementsPreserved ? "是" : "否"}）`,
      );
    }
  } finally {
    // 与 electron-builder 的 disposeOnBuildFinish 对齐：签完即删临时钥匙串（含解出的 p12）。
    signing.cleanup();
  }
}

// 能签名才能公证：与 app 同理，凭据齐全才提交（API Key 优先，Apple ID 兜底）。
// 与"本次是否重签"解耦：工具树已签好时也可直接公证，不必重签。
if (process.argv.includes("--no-notarize")) {
  console.log("[libreoffice] 跳过公证（--no-notarize 显式指定）");
} else {
  const credentials = resolveNotarizeCredentials();
  if (!credentials.enabled) {
    console.log(`[libreoffice] 跳过公证：${credentials.reason}`);
  } else {
    const verify = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], { encoding: "utf8" });
    if (verify.status !== 0) {
      console.error(`[libreoffice] 公证前签名校验失败：${(verify.stderr ?? "").trim()}`);
      process.exit(1);
    }
    console.log(`[libreoffice] 提交公证（notarytool submit --wait，${credentials.mode === "apiKey" ? "API Key" : "Apple ID"}）`);
    const notarized = notarizeAppBundle({ appPath, credentials });
    if (!notarized.ok) {
      console.error(`[libreoffice] 公证失败：${notarized.reason}`);
      process.exit(1);
    }
    console.log(`[libreoffice] 公证完成并已 staple（提交 id ${notarized.submissionId}）`);
  }
}

const created = createSidecarArchives({ sidecarDir, outDir, names: ["libreoffice"], force: true, cleanBytecodeCaches: false });
if (!created.includes("libreoffice")) {
  console.error("[libreoffice] 未产出归档：请确认工具树标记文件存在");
  process.exit(1);
}

const extension = archiveFileExtension(resolveArchiveFormat());
const archivePath = join(outDir, `libreoffice.${extension}`);
const metaPath = join(outDir, "libreoffice.meta");
const bytes = statSync(archivePath).size;
const sha256 = createHash("sha256").update(readFileSync(archivePath)).digest("hex");

// 分发用文件名：带平台、架构、组件版本与出包日期，四个平台的包放到同一目录也不会撞名。
// 例如 libreoffice-mac-arm64-25.8.7-20261027.7z。
// 只保留这一个名字：归档先按规范名 libreoffice.7z 产出（createSidecarArchives 的约定），
// 算完 sha256 后直接改名过去，不再额外留一份规范名副本。
const platformTag = (() => {
  const os = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : process.arch;
  return `${os}-${arch}`;
})();
const marker = readFileSync(metaPath, "utf8").trim();
const componentVersion = marker.split("|")[1] ?? "unknown";
const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
const distName = `libreoffice-${platformTag}-${componentVersion}-${dateTag}`;
const distArchivePath = join(outDir, `${distName}.${extension}`);
const distMetaPath = join(outDir, `${distName}.meta`);
rmSync(distArchivePath, { force: true });
rmSync(distMetaPath, { force: true });
renameSync(archivePath, distArchivePath);
renameSync(metaPath, distMetaPath);

console.log("");
console.log(`  分发包名称：${distName}.${extension}`);
console.log(`  组件包：${distArchivePath}`);
console.log(`  体积  ：${bytes} B（${(bytes / 1024 / 1024).toFixed(2)} MB）`);
console.log(`  sha256：${sha256}`);
console.log(`  版本标记：${marker}`);
console.log(`  入口  ：${entry || "（沿用现有工具树）"}`);
console.log(`  上传建议名：${distName}.${extension}（清单里登记 URL + sha256）`);
