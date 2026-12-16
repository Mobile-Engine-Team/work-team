import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const preset = new URL("../resources/presets/skills/ai-ppt-generation/", import.meta.url);

test("PPT 预设入口列出的维护资料随包提供", async () => {
  const skill = await readFile(new URL("SKILL.md", preset), "utf8");
  const indexStart = skill.indexOf("**细则出处索引");
  const indexEnd = skill.indexOf("\n## ", indexStart);
  assert.ok(indexStart >= 0 && indexEnd > indexStart, "缺少维护资料索引");
  // planning.md 行会同时说明一个不应使用的旧路径，只校验每行出处列的首个路径。
  const paths = [...skill.slice(indexStart, indexEnd).matchAll(/^\|[^\n]*?\|[^`\n]*`([^`]+\.(?:md|json))`/gm)]
    .map((match) => match[1]);
  assert.ok(paths.length > 0, "索引没有可验证的本地资料");
  for (const path of paths) {
    await assert.doesNotReject(access(new URL(path, preset)), `预设缺少维护资料：${path}`);
  }
  await assert.doesNotReject(access(new URL("SPEC.md", preset)), "README 引用的 SPEC.md 必须保留");
});

test("PPT 预设版本在入口、VERSION 与包清单中一致", async () => {
  const [version, skill, info] = await Promise.all([
    readFile(new URL("VERSION", preset), "utf8"),
    readFile(new URL("SKILL.md", preset), "utf8"),
    readFile(new URL("PACK_INFO.txt", preset), "utf8"),
  ]);
  assert.equal(skill.match(/^  version: "([^"]+)"/m)?.[1], version.trim());
  assert.equal(info.match(/^version=v([^\r\n]+)/m)?.[1], version.trim());
});
