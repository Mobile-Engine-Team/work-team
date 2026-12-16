export const CONFIG_CRYPTO_INFO: "mobilework/client-config/response/v1";
export const MAX_CONFIG_PLAINTEXT_BYTES: 2097152;

/**
 * The request's original token and locally retained ID are the protocol inputs.
 * Throws MobileworkAuthError("CONFIG_DECRYPT_FAILED") on any validation failure.
 */
export function decryptConfig(token: string, requestId: string, data: unknown): Record<string, unknown>;
