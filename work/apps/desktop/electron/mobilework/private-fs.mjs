import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

export const PRIVATE_ACCOUNT_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

export function ensurePrivateDirectorySync(directory) {
  mkdirSync(directory, { recursive: true, mode: PRIVATE_ACCOUNT_DIR_MODE });
  if (process.platform !== "win32") chmodSync(directory, PRIVATE_ACCOUNT_DIR_MODE);
}

export function ensurePrivateDirectoryTreeSync(root, directory) {
  const resolvedRoot = path.resolve(root);
  const resolvedDirectory = path.resolve(directory);
  if (resolvedDirectory !== resolvedRoot && !resolvedDirectory.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`private directory is outside its account root: ${resolvedDirectory}`);
  }
  let current = resolvedDirectory;
  while (true) {
    ensurePrivateDirectorySync(current);
    if (current === resolvedRoot) break;
    current = path.dirname(current);
  }
}

export function chmodPrivateFileSync(file) {
  if (process.platform !== "win32") chmodSync(file, PRIVATE_FILE_MODE);
}
