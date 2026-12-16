import {
  createMobileWorkIpcErrorBody,
  isMobileWorkIpcErrorBody,
} from "@openwork/types/ipc-errors";

export async function invokeWithMobileWorkIpcBoundary(invoke, channel, ...args) {
  try {
    const result = await invoke(channel, ...args);
    if (isMobileWorkIpcErrorBody(result)) throw result;
    return result;
  } catch (error) {
    throw isMobileWorkIpcErrorBody(error)
      ? error
      : createMobileWorkIpcErrorBody(error, { causeCode: channel });
  }
}
