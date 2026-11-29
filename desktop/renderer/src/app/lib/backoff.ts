/**
 * Shared backoff SSOT. The implementation lives in @openwork/types so the
 * renderer and Electron main process use the same labeled retry primitive.
 */
export { exponentialDelays, runWithBudget, sleep } from "@openwork/types/backoff";
