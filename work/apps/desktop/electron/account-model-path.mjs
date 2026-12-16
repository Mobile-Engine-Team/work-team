import path from "node:path";
import { mobileworkAccountRootUnder } from "@openwork/mobilework-paths";
import { readActiveAccountId } from "./account-scoped-env.mjs";

/** 模型源文件按持久账号目录隔离；未登录只使用空的独立目录，绝不回读共享旧文件。 */
export function accountModelsPath(configRoot, accountId = readActiveAccountId(path.join(configRoot, "current-account.json"))) {
  const root = accountId
    ? mobileworkAccountRootUnder(configRoot, accountId)
    : path.join(configRoot, "signed-out");
  return path.join(root, "models.json");
}
