import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { fingerprintSkillDirectory, zipSkillDirectory } from "./skill-package-export.mjs";
import { extractZipToDirectory } from "./zip-extract.mjs";

test("zipSkillDirectory produces a zip whose SKILL.md sits at the archive root", async () => {
  const src = await mkdtemp(path.join(os.tmpdir(), "skill-export-src-"));
  await mkdir(path.join(src, "assets"), { recursive: true });
  await writeFile(path.join(src, "SKILL.md"), "---\nname: demo\n---\nhello");
  await writeFile(path.join(src, "assets", "data.txt"), "payload");

  const zip = await zipSkillDirectory(src);
  assert.ok(zip.length > 4);
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);

  // Round-trip through the install-path extractor: the exported zip must be
  // installable by installSkillZipPackage's resolver (flat SKILL.md at root).
  const out = await mkdtemp(path.join(os.tmpdir(), "skill-export-out-"));
  await extractZipToDirectory(zip, out);
  assert.equal(await readFile(path.join(out, "SKILL.md"), "utf8"), "---\nname: demo\n---\nhello");
  assert.equal(await readFile(path.join(out, "assets", "data.txt"), "utf8"), "payload");
});

test("zipSkillDirectory keeps non-ASCII filenames and skips junk entries", async () => {
  const src = await mkdtemp(path.join(os.tmpdir(), "skill-export-cjk-"));
  await writeFile(path.join(src, "SKILL.md"), "---\nname: 中文技能\n---\n正文");
  await writeFile(path.join(src, "说明 文档.md"), "中文文件名");
  await writeFile(path.join(src, ".DS_Store"), "junk");

  const out = await mkdtemp(path.join(os.tmpdir(), "skill-export-cjk-out-"));
  await extractZipToDirectory(await zipSkillDirectory(src), out);
  assert.equal(await readFile(path.join(out, "说明 文档.md"), "utf8"), "中文文件名");
  assert.equal(await readFile(path.join(out, "SKILL.md"), "utf8"), "---\nname: 中文技能\n---\n正文");
  await assert.rejects(readFile(path.join(out, ".DS_Store"), "utf8"));
});

test("zipSkillDirectory rejects a directory without SKILL.md", async () => {
  const src = await mkdtemp(path.join(os.tmpdir(), "skill-export-empty-"));
  await writeFile(path.join(src, "README.md"), "not a skill");
  await assert.rejects(zipSkillDirectory(src), /SKILL\.md/);
});

test("fingerprintSkillDirectory is stable and detects tracked-file changes", async () => {
  const src = await mkdtemp(path.join(os.tmpdir(), "skill-fp-"));
  await mkdir(path.join(src, "scripts"), { recursive: true });
  await writeFile(path.join(src, "SKILL.md"), "---\nname: demo\n---\nhello");
  await writeFile(path.join(src, "scripts", "run.py"), "print(1)");
  await writeFile(path.join(src, ".DS_Store"), "junk");

  const baseline = await fingerprintSkillDirectory(src);
  assert.match(baseline, /^[0-9a-f]{32}$/);

  // 同内容重算结果一致。
  assert.equal(await fingerprintSkillDirectory(src), baseline);

  // 追踪文件内容变化 → 指纹变化。
  await writeFile(path.join(src, "scripts", "run.py"), "print(2)");
  const afterContent = await fingerprintSkillDirectory(src);
  assert.notEqual(afterContent, baseline);

  // 新增文件 → 指纹变化。
  await writeFile(path.join(src, "extra.md"), "new file");
  const afterAdd = await fingerprintSkillDirectory(src);
  assert.notEqual(afterAdd, afterContent);

  // 垃圾条目（.DS_Store）不参与指纹：仅改垃圾文件，指纹不变。
  await writeFile(path.join(src, ".DS_Store"), "other junk");
  assert.equal(await fingerprintSkillDirectory(src), afterAdd);

  // 删除新增文件 → 回到内容变化后的指纹。
  await rm(path.join(src, "extra.md"));
  assert.equal(await fingerprintSkillDirectory(src), afterContent);
});
