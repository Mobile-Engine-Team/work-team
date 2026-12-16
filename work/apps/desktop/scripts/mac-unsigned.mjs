// 本地与 CI 共用：显式禁用应用和 DMG 的证书签名、公证，避免发现本机钥匙串证书。
export function applyMacUnsignedEnvironment(env = process.env) {
  if (env.MOBILEWORK_MAC_UNSIGNED !== "1") return;
  for (const key of Object.keys(env)) {
    if (/^(CSC_|APPLE_|MACOS_NOTARIZE$)/.test(key)) delete env[key];
  }
  env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
  env.MACOS_NOTARIZE = "false";
}

export function macUnsignedOverrides(env = process.env) {
  return env.MOBILEWORK_MAC_UNSIGNED === "1"
    ? { forceCodeSigning: false, mac: { identity: null, notarize: false }, dmg: { sign: false } }
    : {};
}
