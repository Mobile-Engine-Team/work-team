import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourceRoot = join(repoRoot, "apps/app/src/react-app");
const sourceExtensions = new Set([".ts", ".tsx"]);
const workspaceSettingsErrorSurface = /domains\/(?:workspace\/(?:create-remote-workspace-modal|remote-access-restart|share-workspace-access-panel|use-remote-workspace-connection-editor))\.tsx?$/;
const modelSettingsErrorSurface = /domains\/(?:auth\/mobilework-client|settings\/mobilework\/pages\/models)\.tsx?$/;
const forbidden = [
  { label: "toast.error(error.message)", pattern: /toast\.error\s*\(\s*(?:error|err)\.message/g },
  { label: "toast.error(String(error))", pattern: /toast\.error\s*\(\s*String\s*\(\s*(?:error|err)\s*\)/g },
  { label: "setError(error.message)", pattern: /setError\s*\(\s*(?:error|err)\.message/g },
  {
    label: "setError(error instanceof Error ? error.message : ...)",
    pattern: /setError\s*\(\s*(?:error|err)\s+instanceof\s+Error\s*\?\s*(?:error|err)\.message/g,
  },
  { label: "JSX renders error.message", pattern: /\{\s*(?:error|err)\.message\s*\}/g },
  { label: "JSX renders String(error)", pattern: /\{\s*String\s*\(\s*(?:error|err)\s*\)\s*\}/g },
  {
    label: "workspace boundary reads raw Error.message",
    pattern: /(?:error|caught|nextError)\s+instanceof\s+Error\s*\?\s*(?:error|caught|nextError)\.message/g,
    pathPattern: workspaceSettingsErrorSurface,
  },
  {
    label: "workspace UI renders raw remote access error",
    pattern: />\s*\{\s*props\.remoteAccess\.error\s*\}/g,
    pathPattern: workspaceSettingsErrorSurface,
  },
  {
    label: "model settings stores raw Error.message",
    pattern: /set(?:Load|Sync)Error\s*\(\s*(?:error|err)\s+instanceof\s+Error\s*\?\s*(?:error|err)\.message/g,
    pathPattern: modelSettingsErrorSurface,
  },
  {
    label: "model settings renders raw error state",
    pattern: />\s*\{\s*(?:loadError|syncError)\s*\}/g,
    pathPattern: modelSettingsErrorSurface,
  },
  {
    label: "model settings toast renders raw result.error",
    pattern: /description:\s*(?:res|result)\.error\s*[,}]/g,
    pathPattern: modelSettingsErrorSurface,
  },
  {
    label: "model client throws raw result.error",
    pattern: /throw\s+new\s+Error\s*\(\s*(?:res|result)\.error\b/g,
    pathPattern: modelSettingsErrorSurface,
  },
];

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (sourceExtensions.has(extname(entry.name)) && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx")) {
      files.push(path);
    }
  }
  return files;
}

const violations = [];
for (const path of await sourceFiles(sourceRoot)) {
  const content = await readFile(path, "utf8");
  const repoPath = relative(repoRoot, path);
  for (const rule of forbidden) {
    if (rule.pathPattern && !rule.pathPattern.test(repoPath)) continue;
    for (const match of content.matchAll(rule.pattern)) {
      const line = content.slice(0, match.index).split("\n").length;
      violations.push(`${repoPath}:${line}: ${rule.label}`);
    }
  }
}

if (violations.length > 0) {
  console.error("User-visible raw error guard failed:\n" + violations.join("\n"));
  process.exitCode = 1;
} else {
  console.log("User-visible raw error guard passed.");
}
