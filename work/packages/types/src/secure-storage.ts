/** 桌面启动安全存储检查结果；不携带凭据、密钥或系统异常原文。 */
export type SecureStorageStatus =
  | { state: "ready" }
  | {
      state: "unavailable";
      reason: "access-unavailable" | "no-keychain" | "key-unreadable";
      recovery: "retry" | "restart";
    };
