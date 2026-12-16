import { readdirSync } from "node:fs";
import { join } from "node:path";

/** 递归列出目录下的全部文件（读不到就返回空数组）。 */
export function readDirectory(dir) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    const next = join(dir, entry.name);
    if (entry.isDirectory()) {
      return readDirectory(next);
    }
    if (entry.isFile()) {
      return [next];
    }
    return [];
  });
}
