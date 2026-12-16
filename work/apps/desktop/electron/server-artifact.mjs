import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const electronDir = path.dirname(fileURLToPath(import.meta.url));

/** Shared resolution for the embedded server and its in-process libraries. */
export function resolveServerArtifact(relativePath, options = {}) {
  const isDev = options.isDev ?? process.env.MOBILEWORK_DEV_MODE === "1";
  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  const exists = options.exists ?? existsSync;
  const dev = path.resolve(electronDir, "..", "..", "server", "dist", relativePath);
  const packaged = [
    path.resolve(electronDir, "..", "server", "dist", relativePath),
    ...(resourcesPath ? [path.resolve(resourcesPath, "server", "dist", relativePath)] : []),
  ];
  const candidates = isDev ? [dev, ...packaged] : [...packaged, dev];
  const artifact = candidates.find((candidate) => exists(candidate));
  if (!artifact) throw new Error(`Server artifact unavailable: ${relativePath}`);
  return artifact;
}
