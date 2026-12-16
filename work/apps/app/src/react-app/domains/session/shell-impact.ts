/**
 * shell 风险分级的**影响文案**渲染 —— 槽位 → 用户看得懂的一句话。
 *
 * 文案由固定模板按槽位生成，不由模型自由措辞（SRS 4.1.5）：句式统一、不出现
 * 「工作区」「主目录」「不可逆」这类研发术语，只回答「动的是哪儿、有多少东西、
 * 找不找得回来」。
 *
 * 句式分两族：
 * - 路径类（删除/覆盖/改写/新建/读取）走 T1 主模板：
 *   `会{动作}{位置}里的{对象}。{归属说明}` —— 槽位全部来自 shell-risk 的静态分析；
 * - 其余（脚本、凭据、进程、系统、外发、未知）没有可推导的路径槽位，用各自定式，
 *   避免拼出「会删掉本机网络端口里的…」这种读不通的句子。
 *
 * 所有中文措辞与其余语言一样进 i18n（键前缀 `session.shell_impact_`）。
 */

import { t } from "@/i18n";
import type { ShellImpact, ShellImpactAction, ShellImpactObject } from "./shell-risk";
import type { PathLocation, PersonalFolderKind } from "./workspace-path-boundary";

const ACTION_KEYS: Record<ShellImpactAction, string> = {
  delete: "session.shell_impact_action_delete",
  overwrite: "session.shell_impact_action_overwrite",
  rewrite: "session.shell_impact_action_rewrite",
  create: "session.shell_impact_action_create",
  read: "session.shell_impact_action_read",
};

const LOCATION_KEYS: Record<PathLocation, string> = {
  workspace: "session.shell_impact_location_workspace",
  outside: "session.shell_impact_location_outside",
  personal: "session.shell_impact_location_personal",
  system: "session.shell_impact_location_system",
  disk: "session.shell_impact_location_disk",
};

/** 个人文件夹的显示名（`~/下载/x` → 「下载」）。 */
const FOLDER_KEYS: Record<PersonalFolderKind, string> = {
  desktop: "session.shell_impact_folder_desktop",
  downloads: "session.shell_impact_folder_downloads",
  documents: "session.shell_impact_folder_documents",
  pictures: "session.shell_impact_folder_pictures",
  movies: "session.shell_impact_folder_movies",
  music: "session.shell_impact_folder_music",
  library: "session.shell_impact_folder_library",
  public: "session.shell_impact_folder_public",
  templates: "session.shell_impact_folder_templates",
};

const OBJECT_KEYS: Record<ShellImpactObject, string> = {
  all_files: "session.shell_impact_object_all_files",
  named_file: "session.shell_impact_object_named_file",
  named_folder: "session.shell_impact_object_named_folder",
  folders: "session.shell_impact_object_folders",
  env: "session.shell_impact_object_env",
  registry: "session.shell_impact_object_registry",
  unknown: "session.shell_impact_object_unknown",
};

function ownershipOf(impact: ShellImpact): string {
  return t(impact.insideWorkspace ? "session.shell_impact_inside" : "session.shell_impact_outside");
}

function objectText(impact: ShellImpact): string {
  // 整块磁盘没有「文件」可言，统一说「全部内容」。
  const key =
    impact.location === "disk" ? "session.shell_impact_object_entire" : OBJECT_KEYS[impact.object ?? "unknown"];
  if (key === OBJECT_KEYS.named_file || key === OBJECT_KEYS.named_folder) {
    return impact.objectName
      ? t(key, { name: impact.objectName })
      : t("session.shell_impact_object_named_file_unknown");
  }
  return t(key);
}

/** 位置槽位：个人文件夹点名真实涉及的那一个，其余按类别说。 */
function locationText(impact: ShellImpact): string {
  const location = impact.location ?? "outside";
  // `~/下载/x` 说「你电脑上的「下载」文件夹」—— SRS 4.1.5 里的
  // 「你电脑上「桌面」和「下载」两个文件夹」只是那条示例的措辞，不能当固定文案照抄，
  // 否则删「下载」里的东西会把「桌面」也捎上，位置就不准了。
  if (location === "personal" && impact.locationFolder) {
    return t("session.shell_impact_location_personal_named", {
      // 磁盘上的中文原名优先（`视频` / `影片` 各平台叫法不同，照抄用户自己的最准）。
      folder: impact.locationFolderName ?? t(FOLDER_KEYS[impact.locationFolder]),
    });
  }
  return t(LOCATION_KEYS[location]);
}

/** T1 主模板（路径类）。 */
function describePathImpact(impact: ShellImpact): string {
  // 读取没有「改动」可说：不追加归属句。否则会拼出「会读取…。改动都在当前空间文件夹内！」
  // 这种自相矛盾的文案；位置本身也可能只是拿不到路径参数时的兜底假设（如 `git status`）。
  if (impact.action === "read") {
    return t("session.shell_impact_template_read", {
      // 读取说的是「读到哪儿」，与删除/覆盖的「改动在哪儿」区分开；工作区内的
      // 兜底目标统一叫「目标空间文件夹」。
      location:
        impact.location === "workspace"
          ? t("session.shell_impact_location_workspace_read")
          : locationText(impact),
      object: objectText(impact),
    });
  }
  return t("session.shell_impact_template", {
    action: t(ACTION_KEYS[impact.action ?? "overwrite"]),
    location: locationText(impact),
    object: objectText(impact),
    ownership: ownershipOf(impact),
  });
}

/** 影响字段文案（弹窗「影响」行 / 会话流留痕共用同一份渲染）。 */
export function describeShellImpact(impact: ShellImpact): string {
  switch (impact.kind) {
    case "path":
      return describePathImpact(impact);
    case "script":
      // 脚本改哪儿推不出来，不套文件归属说明（`powershell -Command Remove-Item C:\temp` 就不是当前空间）。
      return impact.objectName
        ? t("session.shell_impact_script", { name: impact.objectName })
        : t("session.shell_impact_script_unknown");
    case "remote_script":
      return t("session.shell_impact_remote_script");
    case "credential":
      return impact.objectName
        ? t("session.shell_impact_credential", { name: impact.objectName })
        : t("session.shell_impact_credential_unknown");
    case "process":
      // 进程/端口不是文件改动，「改动在不在当前空间」这句不适用，故不带归属说明。
      return t("session.shell_impact_process");
    case "launch_app":
      return t("session.shell_impact_launch_app");
    case "mount_volume":
      return t("session.shell_impact_mount_volume");
    case "app_attr":
      return t("session.shell_impact_app_attr");
    case "permission":
      // 改权限 / 改归属 / 改属性：动的是目标路径上的权限，文件内容不变，故不走 T1 的「{动作}」槽位。
      return t("session.shell_impact_permission", {
        location: locationText(impact),
        object: objectText(impact),
        ownership: ownershipOf(impact),
      });
    case "system":
      return t("session.shell_impact_system", { ownership: ownershipOf(impact) });
    case "privilege":
      return t("session.shell_impact_privilege", { ownership: ownershipOf(impact) });
    case "egress":
      return t("session.shell_impact_egress", { ownership: ownershipOf(impact) });
    case "download":
      return t("session.shell_impact_download", { ownership: ownershipOf(impact) });
    case "disk":
      return t("session.shell_impact_disk");
    case "network":
      return t("session.shell_impact_network");
    case "unknown":
    default:
      // 命令判不出来时位置也未知：不能套「改动在/不在当前空间」的归属句，
      // 否则会出现「影响范围无法确定。改动不在当前空间里！」这种自相矛盾的话。
      return t("session.shell_impact_unknown");
  }
}
