import { MobileworkAuthError } from "./errors";
import { mobileworkEnvironmentFromGateway, mobileworkGatewayMatchesEnvironment } from "@openwork/types/mobilework-environment";

export type MobileworkEnvironmentName = "uat" | "prod";

export interface MobileworkEnvironment {
  name: MobileworkEnvironmentName;
  gatewayBase: string;
}

export function originOf(raw: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.origin && url.origin !== "null" ? url.origin : null;
}

function explicitEnvironmentName(env: NodeJS.ProcessEnv): MobileworkEnvironmentName | null {
  const value = String(env.MOBILEWORK_ENV_NAME ?? "").trim().toLowerCase();
  if (!value) return null;
  if (value === "uat" || value === "prod") return value;
  throw new MobileworkAuthError(
    "ENV_UNRESOLVED",
    "客户端环境标识无效，MOBILEWORK_ENV_NAME 必须是 uat 或 prod",
  );
}

export function resolveMobileworkEnvironment(env: NodeJS.ProcessEnv = process.env): MobileworkEnvironment {
  const managedGatewayRaw = String(env.MOBILEWORK_GATEWAY_BASE ?? "").trim();
  const managedGateway = originOf(managedGatewayRaw);
  if (managedGatewayRaw && !managedGateway) {
    throw new MobileworkAuthError(
      "ENV_UNRESOLVED",
      "客户端受管网关地址无效，无法确定运行环境",
    );
  }
  const gatewayBase =
    managedGateway
    ?? originOf(String(env.CMCC_BASE ?? "").trim())
    ?? originOf(String(env.OIDC_BASE_URL ?? "").trim());
  if (!gatewayBase) {
    throw new MobileworkAuthError("ENV_UNRESOLVED", "客户端环境配置缺失，无法确定网关地址");
  }

  const explicitName = explicitEnvironmentName(env);
  const mappedName = mobileworkEnvironmentFromGateway(gatewayBase);
  if (explicitName && !mobileworkGatewayMatchesEnvironment(gatewayBase, explicitName)) {
    throw new MobileworkAuthError(
      "ENV_UNRESOLVED",
      "客户端环境标识与网关地址不一致，请检查 UAT/PROD 配置",
    );
  }

  const name = explicitName ?? mappedName;
  if (!name) {
    throw new MobileworkAuthError("ENV_UNRESOLVED", "客户端环境配置缺失，无法确定 UAT/PROD 环境");
  }

  return { name, gatewayBase };
}
