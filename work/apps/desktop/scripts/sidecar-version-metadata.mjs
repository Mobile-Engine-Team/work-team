export function selectSidecarVersionMetadata(candidates) {
  const required = ["openwork-server"];
  const versions = Object.fromEntries(required.map(name => [name, candidates[name]]));
  const missing = Object.entries(versions).filter(([, info]) => !info?.version || !info.sha256).map(([name]) => name);
  if (missing.length) throw new Error(`Sidecar version metadata incomplete for: ${missing.join(", ")}`);
  return versions;
}
