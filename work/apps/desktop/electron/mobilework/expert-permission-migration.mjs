import { lstat, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { applyEdits, findNodeAtLocation, modify, parseTree } from "jsonc-parser";
import { isAlias, isMap, isScalar, parseDocument } from "yaml";
import { mobileworkGlobalAgentPath } from "@openwork/mobilework-paths";
import { writeFileDurable } from "./atomic-write.mjs";
import { removeWithRetry, renameWithRetry } from "./skill-filesystem.mjs";

function migrateMarkdown(content, file) {
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(content);
  if (!match) return content;
  const doc = parseDocument(match[2]);
  if (doc.errors.length || !isMap(doc.contents)) throw new Error(`专家权限迁移遇到无效 YAML：${file}`);
  const rawPermission = doc.get("permission", true);
  const permission = isAlias(rawPermission) ? rawPermission.resolve(doc) : rawPermission;
  if (!isMap(permission) || !permission.has("task")) return content;
  if (permission.has("subagent")) {
    // 新键已是 SDK 的权威规则，旧键不能合并进来扩大成员范围。
    permission.delete("task");
  } else {
    for (const pair of permission.items) {
      if (isScalar(pair.key) && pair.key.value === "task") pair.key.value = "subagent";
    }
  }
  const eol = match[1].endsWith("\r\n") ? "\r\n" : "\n";
  const frontmatter = doc.toString({ lineWidth: 0 }).trimEnd().replace(/\n/g, eol);
  return match[1] + frontmatter + match[3] + content.slice(match[0].length);
}

function migrateJson(content, file) {
  const errors = [];
  const root = parseTree(content, errors, { allowTrailingComma: true });
  if (errors.length || root?.type !== "object") throw new Error(`专家权限迁移遇到无效 JSON：${file}`);
  const locations = [];
  const collect = (rolePath) => {
    const location = [...rolePath, "permission"];
    const permission = findNodeAtLocation(root, location);
    if (permission?.type !== "object") return;
    const legacy = permission.children.filter(pair => pair.children[0].value === "task");
    const current = permission.children.filter(pair => pair.children[0].value === "subagent");
    if (legacy.length > 1 || current.length > 1) throw new Error(`专家权限迁移遇到重复权限键：${file}`);
    if (legacy.length) locations.push(location);
  };
  if (path.basename(file) === "expert.json") {
    for (const name of ["agent", "primary_agent"]) collect([name]);
    const members = findNodeAtLocation(root, ["subagents"]);
    if (members?.type === "array") members.children.forEach((_, index) => collect(["subagents", index]));
  } else {
    collect([]);
    const agents = findNodeAtLocation(root, ["agent"]);
    if (agents?.type === "object") {
      for (const property of agents.children) collect(["agent", property.children[0].value]);
    }
  }
  let result = content;
  for (const location of locations) {
    const permission = findNodeAtLocation(parseTree(result), location);
    if (permission.children.some(pair => pair.children[0].value === "subagent")) {
      result = applyEdits(result, modify(result, [...location, "task"], undefined, {}));
    } else {
      const token = permission.children.find(pair => pair.children[0].value === "task").children[0];
      result = applyEdits(result, [{ offset: token.offset, length: token.length, content: '"subagent"' }]);
    }
  }
  return result;
}

/** 安装和启动对账共用：先完整校验，再原子更新包内权威文件，投影与索引沿原流程重建。 */
export async function migrateExpertPackagePermissions(packageDir, agentIds) {
  for (const relative of ["", ".opencode", ".opencode/agents"]) {
    const directory = path.join(packageDir, relative);
    const stat = await lstat(directory).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error(`专家权限迁移不能穿过链接或非目录：${directory}`);
  }
  const files = ["expert.json", "opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"];
  for (const id of agentIds) {
    const fileName = path.basename(mobileworkGlobalAgentPath(id));
    files.push(`.opencode/agents/${fileName}`);
  }
  const changes = [];
  for (const relative of files) {
    const file = path.join(packageDir, relative);
    const stat = await lstat(file).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) continue;
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`专家权限迁移只接受普通文件：${file}`);
    const before = await readFile(file, "utf8");
    const after = relative.endsWith(".md") ? migrateMarkdown(before, file) : migrateJson(before, file);
    if (after !== before) changes.push({ file, content: after });
  }
  for (const change of changes) {
    await writeFileDurable(change.file, change.content, {
      rename: (from, to) => renameWithRetry({ rename }, from, to),
      remove: target => removeWithRetry({ rm }, target),
    });
  }
  return changes.map(change => change.file);
}
