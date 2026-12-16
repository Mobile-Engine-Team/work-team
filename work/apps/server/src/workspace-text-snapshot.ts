import { open, stat } from "node:fs/promises";
import { ApiError } from "./errors.js";
import { decodeWorkspaceText } from "./text-encoding.js";

type FileVersion = { size: number; mtimeMs: number; ctimeMs: number; ino: number };

function sameVersion(left: FileVersion, right: FileVersion) {
  // Electron's Node 22 on Windows can report dev=0 for stat(path), while
  // fstat(handle) returns the volume ID. It is not a comparable version field.
  return left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs
    && left.ino === right.ino;
}

/** Read one file handle and verify that neither its contents nor the named file changed. */
export async function readWorkspaceTextSnapshot(
  path: string,
  maxBytes: number,
  io: { open: typeof open; stat: (path: string) => Promise<FileVersion> } = { open, stat },
) {
  const file = await io.open(path, "r");
  let snapshot: { content: Buffer; version: FileVersion };
  try {
    const before = await file.stat();
    if (!before.isFile()) throw new ApiError(404, "file_not_found", "File not found");
    if (before.size > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds size limit", { maxBytes, size: before.size });
    }
    const content = await file.readFile();
    const after = await file.stat();
    if (!sameVersion(before, after) || content.byteLength !== after.size) {
      throw new ApiError(409, "file_changed_during_read", "File changed while its preview was being read");
    }
    snapshot = { content, version: after };
  } finally {
    await file.close();
  }
  // Release the read handle before checking the pathname: Windows writers may
  // need to replace the file, and the preview must not hold their destination open.
  const current = await io.stat(path);
  if (!sameVersion(snapshot.version, current)) {
    throw new ApiError(409, "file_changed_during_read", "File changed while its preview was being read");
  }
  const { content, encoding } = decodeWorkspaceText(snapshot.content);
  return { content, encoding, bytes: current.size, updatedAt: current.mtimeMs };
}
