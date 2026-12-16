#!/usr/bin/env node
// Build tar.gz archives for large sidecar runtime dirs (python/node/libreoffice).
// Windows installers and Linux deb/rpm ship sidecar-archives/ instead of ~10k loose files;
// install hooks (NSIS customInstall / deb|rpm postinst) or runtime extract them back into
// resources/sidecars. mac 与 Linux AppImage 仍 ship 散文件（AppImage 挂载只读，无法安装期解压）。
//
// Usage: node prepare-sidecar-archives.mjs --outdir <dir> [--force]
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createSidecarArchives, resolveTarCommand } from "../electron/mobilework/sidecar-archives.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");

const readArg = (name) => {
  const raw = process.argv.slice(2);
  const direct = raw.find((arg) => arg.startsWith(`${name}=`));
  if (direct) return direct.split("=")[1];
  const index = raw.indexOf(name);
  if (index >= 0 && raw[index + 1]) return raw[index + 1];
  return null;
};
const hasFlag = (name) => process.argv.slice(2).includes(name);

const outDir = resolve(readArg("--outdir") || join(desktopRoot, "resources", "sidecar-archives"));
const force = hasFlag("--force") || process.env.MOBILEWORK_SIDECAR_ARCHIVES_FORCE === "1";
const sidecarDir = join(desktopRoot, "resources", "sidecars");
const tarCommand = resolveTarCommand();

createSidecarArchives({ sidecarDir, outDir, tarCommand, force });
