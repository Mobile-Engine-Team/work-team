// MAF 合规检测插件的打包入口（薄壳）。
//
// 逻辑主体在 packages/maf-shield/src/opencode-plugin.ts（单一来源）；本文件只负责
// 按运行环境解析 models.json 路径、接入宿主审核通道并导出插件工厂。构建链路与另外三个 openwork 插件
// 一致：`bun build`（apps/server package.json 的 build 脚本）把 maf-shield 源码
// 内联成自包含的 dist/mobilecoder-plugins/maf-shield.js，经 electron-builder 的
// extraResources 进安装包，再由 openwork-runtime-config 注入所有工作区的引擎配置。
//
// 注意：本文件被 tsconfig.json exclude——它直接 import maf-shield 的 TS 源码
// （rootDir 之外，tsc 无法 emit），交给 bun build 编译。

import path from "node:path";
import { MAF_CONFIG_UNAVAILABLE_CODE, MAF_MODERATE_PATH } from "@openwork/maf-shield/host-contract";
import type { ModerateV2Response } from "../../../../packages/maf-shield/src/types.ts";
import { MafConfigUnavailableError, type ModerateTransport } from "../../../../packages/maf-shield/src/transport.ts";
import { uiBridgeRequest } from "./ui-control-bridge.js";
import { readRunTraceparent } from "./engine-trace-registry.js";

import { mobileworkRoot } from "@openwork/mobilework-paths";

import { createMafShieldPlugin } from "../../../../packages/maf-shield/src/opencode-plugin.ts";

function createMafDesktopTransport(timeoutMs: number): ModerateTransport {
  return {
    async moderate(request, gate) {
      // 从 run trace registry 查到当前轮次的 W3C 上下文：注入宿主桥请求头后，主进程
      // 的 MAF span 会挂进引擎 session trace（同一 trace id）。查不到则保持原行为。
      const traceparent = readRunTraceparent(process.env, request?.Extensions);
      const result = await uiBridgeRequest(MAF_MODERATE_PATH, {
        method: "POST", body: { request, facet: gate?.facet, provider: gate?.provider },
        ...(traceparent ? { headers: { traceparent } } : {}),
        // 云配置补拉预算 10s，加本次审核预算和本机桥的调度余量。
        timeoutMs: timeoutMs + 15_000,
      });
      // 宿主用原因码区分「配置没拉到」与「MAF 服务不可达」：前者抛专用错误，
      // 客户端据此不重试、并让插件把话术换成「配置信息拉取失败，请重试」。
      if (result && typeof result === "object"
        && Reflect.get(result, "ok") === false
        && Reflect.get(result, "error") === MAF_CONFIG_UNAVAILABLE_CODE) {
        throw new MafConfigUnavailableError();
      }
      if (!result || typeof result !== "object" || !("Result" in result) || !("ResponseMetadata" in result)) {
        throw new Error("MAF 宿主审核服务暂时不可用");
      }
      // 宿主返回的已是 V2 形状（旁路检测 wire 由主进程 maf.mjs 统一翻译），交给 ModerateClient 归一化。
      return result as ModerateV2Response;
    },
  };
}

// 与主进程 store.mjs 同一个路径口径（它的 _configDir 默认就是 ~/.mobilework）。
// mobileworkRoot() 默认参数即 os.homedir()，主入口零第三方依赖，bun build 可以
// 安全内联成自包含 bundle。
export const MafShield = createMafShieldPlugin({
  modelsJsonPath: path.join(mobileworkRoot(), "models.json"),
  createTransport: createMafDesktopTransport,
});

export default MafShield;
