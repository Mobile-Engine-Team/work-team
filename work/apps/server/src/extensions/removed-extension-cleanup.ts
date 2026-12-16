import { rm, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * 一次性清理：删除已移除扩展在磁盘上残留的凭据目录。
 *
 * Google Workspace 扩展（`preview` 态）被整体移除后，已连接过的用户在
 * `<configDir>/extensions/google-workspace/` 下仍留有 OAuth 令牌库与加密密钥。
 * 管理它们的代码已经不存在，用户也再点不到「断开连接」，令牌会无限期滞留。
 *
 * 这里只删本地文件，**不向 Google 发吊销请求** —— 那需要保留整套 OAuth 客户端代码，
 * 与「移除该扩展」的目标冲突。用户如需彻底撤销授权，应到 Google 账号的
 * 「第三方应用访问权限」页面移除 MobileWork。这一点已写进 PR 说明与移除记录。
 *
 * 幂等：目录不存在时静默返回；删除失败也不抛 —— 清理不该阻断服务端启动。
 */
// TODO(2027-02-01): 移除该扩展后至少跨两个发布周期再删本函数与其调用点。
// 届时绝大多数用户已启动过带清理逻辑的版本，残留目录不复存在。
const REMOVED_EXTENSION_DIRS = ["google-workspace"];

/** @returns 本次**确实存在并被删掉**的目录（不含本来就不存在的），供调用方按需记日志。 */
export async function cleanupRemovedExtensionData(configDir: string): Promise<string[]> {
  const removed: string[] = [];
  for (const name of REMOVED_EXTENSION_DIRS) {
    const target = join(configDir, "extensions", name);
    try {
      // 先探再删：rm 的 force 对不存在的路径也不报错,不先探就无法区分
      // 「删掉了残留」与「本来就没有」,返回值会谎报。
      await stat(target);
    } catch {
      continue;
    }
    try {
      await rm(target, { recursive: true, force: true });
      removed.push(target);
    } catch {
      // 权限/占用等问题不该拖垮启动；下次启动会再试一次。
    }
  }
  return removed;
}
