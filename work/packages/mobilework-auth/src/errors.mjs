export class MobileworkAuthError extends Error {
  /**
   * @param {import('./errors.d.mts').MobileworkAuthErrorCode} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "MobileworkAuthError";
    /** @readonly */
    this.code = code;
  }
}

/** @param {unknown} error @returns {error is MobileworkAuthError} */
export function isMobileworkAuthError(error) {
  return error instanceof MobileworkAuthError;
}
