import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeMobileWorkExtensionFailure } from "@openwork/types/extension-errors";
import {
  installSkillDirectory,
  removeSharedSkill,
  toSkillInstallError,
  toSkillInstallResult,
  validateImportedSkillDirectory,
} from "../mobilework/skill-filesystem.mjs";
import { installSkillZipPackage } from "../mobilework/engine.mjs";
import { fingerprintSkillDirectory, zipSkillDirectory } from "../mobilework/skill-package-export.mjs";
import { internalSystemSkillMutationDenied } from "../mobilework/system-skill-policy.mjs";
import { NOT_HANDLED } from "./not-handled.mjs";

/** @typedef {{ ok: boolean, action?: string, errorCode?: string, id?: string, error?: string }} SkillInstallOperationResult */

/**
 * @param {unknown} value
 * @returns {value is SkillInstallOperationResult}
 */
function isSkillInstallOperationResult(value) {
  return typeof value === "object"
    && value !== null
    && typeof Reflect.get(value, "ok") === "boolean";
}

// 技能文件簇 case(导入/zip/读取/卸载/导出),从 main.mjs 的 handleDesktopInvoke
// 整块拆出(零行为变化的纯代码搬运)。技能目录操作来自 workspace-store.mjs,
// execResult 仍由 main.mjs 注入(dispatch 与 store 共用,见 P0b 记录)。
export function createSkillCases({
  validateSkillName,
  ensureProjectSkillRoot,
  findSkillFile,
  execResult,
  installSkillZip = installSkillZipPackage,
  openPath = async (_target) => "",
}) {
  return async function handleSkillCases(_event, command, args) {
    switch (command) {
      case "importSkill": {
        const projectDir = String(args[0] ?? "").trim();
        const sourceDir = String(args[1] ?? "").trim();
        const overwrite = args[2]?.overwrite === true;
        if (!projectDir || !sourceDir) {
          return normalizeMobileWorkExtensionFailure({
            ok: false,
            errorCode: "io_error",
            error: "缺少技能来源或工作目录",
          });
        }
        let name;
        try {
          name = validateSkillName(path.basename(sourceDir));
          await validateImportedSkillDirectory(sourceDir, name);
          const denied = internalSystemSkillMutationDenied(name);
          if (denied) {
            return normalizeMobileWorkExtensionFailure({
              ok: false,
              errorCode: "invalid_skill",
              id: name,
              error: denied.error,
            });
          }
          const skillRoot = await ensureProjectSkillRoot(projectDir);
          const destination = path.join(skillRoot, name);
          const installed = await installSkillDirectory(sourceDir, destination, { overwrite });
          if (!isSkillInstallOperationResult(installed)) {
            throw new Error("Skill installer returned an invalid result");
          }
          const result = toSkillInstallResult(
            name,
            installed,
          );
          if (!isSkillInstallOperationResult(result)) {
            throw new Error("Skill installer returned an invalid public result");
          }
          return result;
        } catch (error) {
          return toSkillInstallError(error, name);
        }
      }
      case "importSkillZip": {
        const projectDir = String(args[0] ?? "").trim();
        const zipPath = String(args[1] ?? "").trim();
        const overwrite = args[2]?.overwrite === true;
        if (!projectDir || !zipPath) {
          return normalizeMobileWorkExtensionFailure({
            ok: false,
            errorCode: "io_error",
            error: "缺少技能压缩包或工作目录",
          });
        }
        let zipBytes;
        try {
          zipBytes = await readFile(zipPath);
        } catch (error) {
          return toSkillInstallError(error);
        }
        // ZIP magic number: 0x50 0x4b ("PK"). Reject non-zip files early with a
        // user-facing message rather than letting the extractor throw.
        if (zipBytes.length < 2 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
          return normalizeMobileWorkExtensionFailure({
            ok: false,
            errorCode: "invalid_zip",
            error: "所选文件不是有效的 zip 压缩包",
          });
        }
        let installedId;
        try {
          const installed = await installSkillZip(projectDir, zipBytes, { overwrite });
          if (!isSkillInstallOperationResult(installed)) {
            throw new Error("Skill installer returned an invalid result");
          }
          const result = normalizeMobileWorkExtensionFailure(
            installed,
          );
          if (!isSkillInstallOperationResult(result)) {
            throw new Error("Skill installer returned an invalid public result");
          }
          if (!result.ok) return result;
          installedId = result.id;
          if (!installedId) throw new Error("Skill installer did not return an id");
          return result;
        } catch (error) {
          return toSkillInstallError(error, installedId);
        }
      }
      case "readLocalSkill": {
        const projectDir = String(args[0] ?? "").trim();
        const name = String(args[1] ?? "").trim();
        const skillPath = await findSkillFile(projectDir, name);
        if (!skillPath) {
          throw new Error("Skill not found");
        }
        return { path: skillPath, content: await readFile(skillPath, "utf8") };
      }
      case "uninstallSkill": {
        const projectDir = String(args[0] ?? "").trim();
        const name = String(args[1] ?? "").trim();
        const skillPath = await findSkillFile(projectDir, name);
        if (!skillPath) {
          return execResult(false, "", "Skill not found in the shared user skills directory");
        }
        await removeSharedSkill(path.dirname(skillPath));
        return execResult(true, `Removed skill ${args[1]}`);
      }
      case "exportSkillZipPackage": {
        // 发布资产中心：按已安装技能的同一解析逻辑找到技能目录，主进程打包回传 zip。
        const name = String(args[1] ?? "").trim();
        if (!name) return { ok: false, error: "缺少技能 ID" };
        const skillPath = await findSkillFile(String(args[0] ?? "").trim(), name);
        if (!skillPath) {
          return { ok: false, id: name, error: "未找到该技能的本地文件" };
        }
        try {
          const zip = await zipSkillDirectory(path.dirname(skillPath));
          return {
            ok: true,
            id: name,
            filename: `${name}.zip`,
            zipBase64: Buffer.from(zip).toString("base64"),
          };
        } catch (error) {
          return {
            ok: false,
            id: name,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      case "skillContentMd5": {
        // 发布资产中心：注册成功后计算技能目录内容指纹，渲染层写入 registry contentMd5。
        // 口径与发布 zip 一致（同 collectFiles 排除规则），指纹不变 ⇒ 发布内容不变。
        const name = String(args[1] ?? "").trim();
        if (!name) return { ok: false, error: "缺少技能 ID" };
        const skillPath = await findSkillFile(String(args[0] ?? "").trim(), name);
        if (!skillPath) {
          return { ok: false, id: name, error: "未找到该技能的本地文件" };
        }
        try {
          return {
            ok: true,
            id: name,
            contentMd5: await fingerprintSkillDirectory(path.dirname(skillPath)),
          };
        } catch (error) {
          return {
            ok: false,
            id: name,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      case "openSkillFolder": {
        // 技能目录由主进程按安装解析（与读取/卸载/导出同一 findSkillFile），再交给系统打开；
        // 属于应用自身产生的路径，不经过工作区外确认（同「打开日志目录」的口径）。
        const name = String(args[0] ?? "").trim();
        if (!name) return { ok: false, error: "缺少技能 ID" };
        try {
          const skillPath = await findSkillFile("", name);
          if (!skillPath) return { ok: false, id: name, error: "未找到该技能的本地文件夹" };
          const dir = path.dirname(skillPath);
          const openError = await openPath(dir);
          if (openError) return { ok: false, id: name, error: openError };
          return { ok: true, id: name, path: dir };
        } catch (error) {
          return { ok: false, id: name, error: error instanceof Error ? error.message : String(error) };
        }
      }
      default:
        return NOT_HANDLED;
    }
  };
}
