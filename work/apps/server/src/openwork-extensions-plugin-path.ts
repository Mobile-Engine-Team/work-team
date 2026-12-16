import { existsSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mobileworkVenusguardDir } from "@openwork/mobilework-paths";
import { mirroredPackagedPluginPath } from "./packaged-mobilecoder-plugins-mirror.js";

declare global {
  namespace NodeJS {
    interface Process {
      resourcesPath?: string;
    }
  }
}

function resourcesPathFromAppAsarPath(path: string): string | null {
  const match = /[\\/]app\.asar(?:[\\/]|$)/.exec(path);
  return match ? path.slice(0, match.index) : null;
}

export function openworkPluginPath(name: string, here = dirname(fileURLToPath(import.meta.url))): string {
  const resourcesPath = resourcesPathFromAppAsarPath(here);
  if (resourcesPath) {
    const electronResourcesPath = process.resourcesPath?.includes("app.asar") ? resourcesPath : process.resourcesPath?.trim();
    return mirroredPackagedPluginPath(join(electronResourcesPath || resourcesPath, "mobilecoder-plugins", `${name}.js`));
  }

  const extension = basename(here) === "dist" ? "js" : "ts";
  return join(here, "mobilecoder-plugins", `${name}.${extension}`);
}

/**
 * VenusGuard 端侧安全插件(启明星辰交付):用户目录下的完整插件包目录,非本仓
 * 构建产物——与上面的单文件内置插件形态不同,不能复用 openworkPluginPath()。
 * 目录由首启落地(打包形态)或手工解压(dev)就位;dist/index.js 不存在时返回
 * undefined,注入链据此跳过,不影响引擎启动。路径统一正斜杠(引擎把开头的
 * `C:/` 判为本地路径插件;`~`/反斜杠形态未验证,不引入)。
 */
export function mobileworkVenusguardPluginPath(): string | undefined {
  const dir = mobileworkVenusguardDir();
  if (!existsSync(join(dir, "dist", "index.js"))) return undefined;
  return dir.split(sep).join("/");
}

export const openworkExtensionsPreviewPluginPath = () => openworkPluginPath("mobilework-extensions-preview");
export const openworkCapabilitiesKnowledgePluginPath = () => openworkPluginPath("mobilework-capabilities-knowledge");
export const openworkInnerBrowserPluginPath = () => openworkPluginPath("inner-browser-tools");
export const openworkResultFilePluginPath = () => openworkPluginPath("mobilework-result-file");
export const openworkLocalTimePluginPath = () => openworkPluginPath("mobilework-local-time");
export const mobileworkSearchPluginPath = () => openworkPluginPath("mobilework-search");
export const mobileworkBuiltinToolPolicyPluginPath = () => openworkPluginPath("mobilework-builtin-tool-policy");
export const mobileworkSkillPolicyPluginPath = () => openworkPluginPath("mobilework-skill-policy");
export const openworkTodoLanguagePluginPath = () => openworkPluginPath("mobilework-todo-language");
export const mobileworkLanguagePolicyPluginPath = () => openworkPluginPath("mobilework-language-policy");
export const openworkCompactionLanguagePluginPath = () => openworkPluginPath("mobilework-compaction-language");
export const openworkCompactionPrunerPluginPath = () => openworkPluginPath("mobilework-compaction-pruner");
export const openworkCompactionCheckpointPluginPath = () => openworkPluginPath("mobilework-compaction-checkpoint");
export const mobileworkFileReaderPluginPath = () => openworkPluginPath("mobilework-file-reader");
export const mobileworkReadImagePluginPath = () => openworkPluginPath("mobilework-read-image");
export const openworkMafShieldPluginPath = () => openworkPluginPath("maf-shield");
export const openworkMobileworkAuthPluginPath = () => openworkPluginPath("mobilework-auth");
export const mobileworkExpertManagerPluginPath = () => openworkPluginPath("mobilework-expert-manager");
export const mobileworkReportingPluginPath = () => openworkPluginPath("mobilework-reporting");
export const openworkOtelPluginPath = () => openworkPluginPath("mobilework-otel");
export const openworkSystemPromptMergePluginPath = () => openworkPluginPath("mobilework-system-prompt-merge");
