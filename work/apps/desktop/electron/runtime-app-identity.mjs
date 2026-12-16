// 主进程及宿主服务共用安装身份；不能按可变环境变量猜测安装包渠道。
import identity from "./app-identity.cjs";
import { readBuildEnvSync } from "./mobilework/build-info.mjs";

export function resolveRuntimeAppIdentity() {
  return identity.resolveAppIdentity({
    dev: process.env.MOBILEWORK_DEV_MODE === "1",
    buildEnv: readBuildEnvSync(),
  });
}
