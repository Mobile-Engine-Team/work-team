/**
 * Trigger a browser "save as" for an in-memory `Blob`. Used by the offline
 * 问题报告 — nothing leaves the device, the user
 * just gets a file. No-op outside a DOM environment (e.g. headless tests).
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  if (typeof document === "undefined") return;
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Revoke on the next tick so the click-initiated download can start first.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
