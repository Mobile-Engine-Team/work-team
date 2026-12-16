import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { CMIT_BUILD_DIR } from "./cmit-browser-runtime.mjs";
import { createResourceArchives, extractResourceArchives, RESOURCE_ARCHIVE_SPECS } from "../electron/mobilework/resource-archives.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.join(
  HERE,
  "..",
  "resources",
  "presets",
  "skills",
  "cmit-browser",
);
const SKILL = path.join(SKILL_DIR, "SKILL.md");
const REQUIREMENTS = path.join(CMIT_BUILD_DIR, "requirements.lock");

test("verifies the build-only cmit-browser wheel pinned by runtime.json", async () => {
  const skill = await readFile(SKILL, "utf8");
  const { wheel: wheelName, sha256: expected } = JSON.parse(await readFile(path.join(CMIT_BUILD_DIR, "runtime.json"), "utf8"));

  assert.match(wheelName, /^[^/\\]+\.whl$/);
  assert.match(expected, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(skill, /^python -m pip install/m);
  assert.match(skill, /无需安装/);

  const digest = createHash("sha256")
    .update(await readFile(path.join(CMIT_BUILD_DIR, wheelName)))
    .digest("hex");
  assert.equal(digest, expected);
});

test("ships only runtime skill files and keeps build inputs outside packaging roots", async () => {
  assert.deepEqual((await readdir(SKILL_DIR)).sort(), ["LICENSE", "LICENSES", "SKILL.md", "THIRD_PARTY_NOTICES.md"]);
  const desktopRoot = path.resolve(HERE, "..");
  const config = YAML.parse(await readFile(path.join(desktopRoot, "electron-builder.yml"), "utf8"));
  for (const platform of ["mac", "linux", "win"]) {
    const resources = [...config.extraResources, ...config[platform].extraResources];
    for (const resource of resources) {
      const relative = path.relative(path.resolve(desktopRoot, resource.from), CMIT_BUILD_DIR);
      assert.ok(relative.startsWith(`..${path.sep}`), `${platform} must not ship build inputs from ${resource.from}`);
    }
  }
  const manifest = JSON.parse(await readFile(path.join(desktopRoot, "resources/presets/manifest.json"), "utf8"));
  const skill = await readFile(SKILL, "utf8");
  const entry = manifest.skills.find((item) => item.id === "cmit-browser");
  assert.equal(skill.match(/version: "([^"]+)"/)?.[1], entry.version);
  assert.doesNotMatch(skill, /runtime\.json|requirements\.lock|\.whl/);
});

test("rebuilds and replaces old Windows presets archives without build inputs", async (t) => {
  const root = await mkdtemp(path.join(HERE, ".cmit-presets-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesDir = path.join(root, "resources");
  const presetsDir = path.join(resourcesDir, "presets");
  const skillDir = path.join(presetsDir, "skills/cmit-browser");
  const outDir = path.join(root, "archives");
  const installed = path.join(root, "installed");
  await mkdir(presetsDir, { recursive: true });
  await cp(SKILL_DIR, skillDir, { recursive: true });
  await cp(CMIT_BUILD_DIR, skillDir, { recursive: true });
  const current = await readFile(path.resolve(HERE, "../resources/presets/manifest.json"), "utf8");
  const previous = JSON.parse(current);
  previous.skills.find((item) => item.id === "cmit-browser").version = "1.1.0";
  const stamp = async (content) => {
    await writeFile(path.join(presetsDir, "manifest.json"), content);
    await writeFile(path.join(presetsDir, RESOURCE_ARCHIVE_SPECS.presets.markerFile), createHash("sha256").update(content).digest("hex") + "\n");
  };
  const build = () => createResourceArchives({ resourcesDir, outDir, names: ["presets"] });
  const extract = () => extractResourceArchives({ archiveRoot: outDir, resourcesPath: installed, names: ["presets"] });
  await stamp(JSON.stringify(previous));
  assert.deepEqual(build(), ["presets"]);
  assert.deepEqual(extract().extracted, ["presets"]);
  const { wheel } = JSON.parse(await readFile(path.join(CMIT_BUILD_DIR, "runtime.json"), "utf8"));
  assert.equal(existsSync(path.join(installed, "presets/skills/cmit-browser", wheel)), true);
  const oldMeta = await readFile(path.join(outDir, "presets.meta"), "utf8");
  for (const name of [wheel, "runtime.json", "requirements.lock"]) await rm(path.join(skillDir, name));
  await stamp(current);
  assert.deepEqual(build(), ["presets"]);
  assert.notEqual(await readFile(path.join(outDir, "presets.meta"), "utf8"), oldMeta);
  assert.deepEqual(extract().extracted, ["presets"]);
  assert.deepEqual((await readdir(path.join(installed, "presets/skills/cmit-browser"))).sort(), ["LICENSE", "LICENSES", "SKILL.md", "THIRD_PARTY_NOTICES.md"]);
  assert.deepEqual(build(), []);
  assert.deepEqual(extract().skipped, ["presets"]);
});

test("pins every cmit-browser requirement with SHA-256", async () => {
  const entries = [];

  for (const line of (await readFile(REQUIREMENTS, "utf8")).split(/\r?\n/)) {
    const requirement = line.match(/^([A-Za-z0-9][^=\s]*)==/);
    if (requirement) {
      entries.push({ name: requirement[1], hasHash: false });
    } else if (/^\s+--hash=sha256:[0-9a-f]{64}(?:\s+\\)?$/.test(line)) {
      const entry = entries.at(-1);
      if (entry) entry.hasHash = true;
    }
  }

  assert.ok(entries.length > 0, "requirements.lock must contain pinned requirements");
  assert.deepEqual(
    entries.filter((entry) => !entry.hasHash).map((entry) => entry.name),
    [],
    "every pinned requirement must include a SHA-256 hash",
  );
});
