#!/usr/bin/env node
// 为插件与预设生成随包资源归档。
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createResourceArchives,
  resourceArchiveNamesForPlatform,
} from "../electron/mobilework/resource-archives.mjs";
import { resolveTarCommand } from "../electron/mobilework/sidecar-archives.mjs";
import { resolveBuildTarget } from "./build-target.mjs";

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
const buildTarget = resolveBuildTarget(process.argv.slice(2));

const outDir = resolve(readArg("--outdir") || join(desktopRoot, "resources", "resource-archives"));
const force = hasFlag("--force") || process.env.MOBILEWORK_RESOURCE_ARCHIVES_FORCE === "1";
const bundledResourcesDir = join(desktopRoot, "resources");
const presetsDir = join(bundledResourcesDir, "presets");
const presetsManifest = join(presetsDir, "manifest.json");

if (existsSync(presetsManifest)) {
  const digest = createHash("sha256").update(readFileSync(presetsManifest)).digest("hex");
  writeFileSync(join(presetsDir, ".mobilework-presets-bundle"), `${digest}\n`, "utf8");
}

createResourceArchives({
  resourcesDir: bundledResourcesDir,
  outDir,
  tarCommand: resolveTarCommand(),
  force,
  names: resourceArchiveNamesForPlatform(buildTarget.platform),
});
