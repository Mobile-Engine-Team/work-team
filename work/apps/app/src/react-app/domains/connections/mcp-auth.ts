import { unwrap } from "@/app/lib/opencode";
import type { Client } from "@/app/types";
import type { MobileWorkError } from "../shared/errors/mobilework-error";

export async function authenticateLocalMcp(
  auth: Client["mcp"]["auth"],
  target: { name: string; directory: string },
  resetCredentials = false,
) {
  if (resetCredentials) unwrap(await auth.remove(target));
  return unwrap(await auth.authenticate(target));
}

export function isMcpRefreshTokenError(error: string | MobileWorkError | null) {
  const message = typeof error === "string"
    ? error
    : [error?.causeCode, error?.diagnosticMessage].filter(Boolean).join("\n");
  return /invalidgranterror|invalid[_ ]grant|invalid refresh token|invalid_refresh_token/i.test(message);
}
