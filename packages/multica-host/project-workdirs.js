import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WorkbenchError } from "./upstream.js";

function empty() {
  return { version: 1, paths: {} };
}

function normalizePath(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function keyOf(userId, projectId) {
  const user = String(userId || "").trim();
  const project = String(projectId || "").trim();
  if (!user || !project) throw new WorkbenchError(422, "缺少账号或项目");
  return { user, project };
}

export function projectWorkdirs(directory) {
  const name = join(directory, "project-workdirs.json");
  let pending = Promise.resolve();

  async function read() {
    try {
      const saved = JSON.parse(await readFile(name, "utf8"));
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return empty();
      const paths =
        saved.paths && typeof saved.paths === "object" && !Array.isArray(saved.paths)
          ? saved.paths
          : {};
      return { version: 1, paths };
    } catch (error) {
      if (error.code === "ENOENT") return empty();
      throw error;
    }
  }

  async function write(next) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = name + "." + randomUUID();
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await rename(temp, name);
    return next;
  }

  function get(userId, projectId) {
    const { user, project } = keyOf(userId, projectId);
    return pending.then(async () => {
      const current = await read();
      const path = normalizePath(current.paths?.[user]?.[project]);
      return { path: path || "" };
    });
  }

  function set(userId, projectId, path) {
    const { user, project } = keyOf(userId, projectId);
    const nextPath = normalizePath(path);
    if (nextPath && nextPath.length > 4096) {
      throw new WorkbenchError(422, "工作目录路径过长");
    }
    const job = pending.then(async () => {
      const current = await read();
      const byUser = {
        ...(current.paths?.[user] && typeof current.paths[user] === "object"
          ? current.paths[user]
          : {}),
      };
      if (nextPath) byUser[project] = nextPath;
      else delete byUser[project];
      const paths = { ...current.paths };
      if (Object.keys(byUser).length) paths[user] = byUser;
      else delete paths[user];
      await write({ version: 1, paths });
      return { path: nextPath };
    });
    pending = job.catch(() => {});
    return job;
  }

  return { file: name, get, set, read };
}
