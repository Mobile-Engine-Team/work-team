import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import {
  buildLinuxPackagingConfig,
  deriveLinuxArchiveExtraResources,
  planLinuxPackaging,
} from "./linux-install-archives.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const { FileMatcher, copyFiles } = builderRequire("app-builder-lib/out/fileMatcher.js");

function looseLinuxExtraResources() {
  const config = YAML.parse(
    readFileSync(path.join(DESKTOP_ROOT, "electron-builder.yml"), "utf8"),
  );
  return config.linux.extraResources;
}

for (const arch of ["x64", "arm64"]) {
  test(`Linux ${arch} 实际拷贝：deb/rpm 仅携带运行时压缩包，AppImage 保留散文件`, async (t) => {
    const root = await mkdtemp(path.join(DESKTOP_ROOT, ".linux-archive-filter-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, "source");
    const looseFiles = ["versions.json", "bun", "rg", "uv", "python3"];
    const runtimeFiles = [
      "python/bin/python3.13", "python/share/man/man1/python3.1",
      "python/share/terminfo/1/1178", "node/bin/node",
    ];
    const archiveFiles = ["python.tar.gz", "python.meta", "node.tar.gz", "node.meta"];
    const files = [
      ...[...looseFiles, ...runtimeFiles].map((name) => `sidecars/${name}`),
      ...archiveFiles.map((name) => `sidecar-archives/${name}`),
    ];
    for (const file of files) {
      const target = path.join(source, "resources", file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `fixture: ${file}`);
    }
    const ymlConfig = { linux: { extraResources: looseLinuxExtraResources() } };
    for (const archives of [false, true]) {
      const destination = path.join(root, archives ? "deb-rpm" : "appimage");
      const config = buildLinuxPackagingConfig({ ymlConfig, overrides: {}, archives, arch });
      const matchers = config.linux.extraResources
        .filter((entry) => ["resources/sidecars", "resources/sidecar-archives"].includes(entry.from))
        .map((entry) => new FileMatcher(path.join(source, entry.from), path.join(destination, entry.to), (value) => value, entry.filter));
      // 使用当前锁定的 electron-builder，覆盖裸目录名会递归拷贝的真实语义。
      await copyFiles(matchers, null, false);
      assert.deepEqual(
        (await readdir(path.join(destination, "sidecars"))).sort(),
        [...looseFiles, ...(archives ? [] : ["python", "node"])].sort(),
      );
      for (const name of [...looseFiles, ...(archives ? [] : runtimeFiles)]) {
        assert.equal(await readFile(path.join(destination, "sidecars", name), "utf8"), `fixture: sidecars/${name}`);
      }
      if (archives) {
        assert.deepEqual((await readdir(path.join(destination, "sidecar-archives"))).sort(), [...archiveFiles].sort());
        for (const name of archiveFiles) {
          assert.equal(await readFile(path.join(destination, "sidecar-archives", name), "utf8"), `fixture: sidecar-archives/${name}`);
        }
      } else {
        await assert.rejects(readdir(path.join(destination, "sidecar-archives")), { code: "ENOENT" });
      }
    }
  });
}

test("deb/rpm archive extraResources derive from the yml loose set", () => {
  const loose = looseLinuxExtraResources();
  const archiveSet = deriveLinuxArchiveExtraResources(loose);

  const archiveSidecars = archiveSet.find((entry) => entry.from === "resources/sidecars");
  assert.ok(archiveSidecars, "sidecars entry must remain (opencode/rg/uv/shims stay loose)");

  // 整目录散文件被压缩包替代
  for (const name of ["python", "node", "libreoffice"]) {
    assert.ok(!archiveSidecars.filter.includes(name), `archive filter must drop ${name}`);
    assert.ok(!archiveSidecars.filter.includes(`${name}/**`), `archive filter must drop ${name}/**`);
  }
  // 用独立预期锁住其他散文件条目，不从生产过滤规则派生预期。
  assert.deepEqual(archiveSidecars.filter, ["versions.json", "bun", "rg", "uv", "python3"]);

  // presets / opencode-plugin-seed 散目录条目被移除，改由 resource-archives 携带
  assert.ok(!archiveSet.some((entry) => entry.from === "resources/presets"));
  assert.ok(!archiveSet.some((entry) => entry.from === "resources/opencode-plugin-seed"));

  // 压缩包目录必须进包
  assert.deepEqual(
    archiveSet.find((entry) => entry.from === "resources/sidecar-archives"),
    { from: "resources/sidecar-archives", to: "sidecar-archives", filter: ["**/*"] },
  );
  assert.deepEqual(
    archiveSet.find((entry) => entry.from === "resources/resource-archives"),
    { from: "resources/resource-archives", to: "resource-archives", filter: ["opencode-plugin-seed.*", "presets.*"] },
  );
});

test("运行时目录的裸名称与子路径均排除，保留相似名称且不修改输入", () => {
  const input = [{
    from: "resources/sidecars", to: "sidecars",
    filter: ["python", "python/**", "python/bin/python3", "node", "node/**/*", "libreoffice", "libreoffice/program/**", "python3", "node-helper", "libreoffice-helper/**"],
  }];
  const before = structuredClone(input);
  const [sidecars] = deriveLinuxArchiveExtraResources(input);
  assert.deepEqual(sidecars.filter, ["python3", "node-helper", "libreoffice-helper/**"]);
  assert.deepEqual(input, before);
});

test("linux packaging splits into AppImage (loose) + deb/rpm (archives) runs", () => {
  const plan = planLinuxPackaging({ platform: "linux", args: [] });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].archives, false);
  assert.deepEqual(plan[0].targetArgs, ["--linux", "AppImage"]);
  assert.equal(plan[1].archives, true);
  assert.deepEqual(plan[1].targetArgs, ["--linux", "deb", "rpm"]);
  assert.notEqual(plan[0].configFile, plan[1].configFile);

  // 非 Linux 主机与 --dir 维持单次调用（yml 散文件语义）
  assert.equal(planLinuxPackaging({ platform: "linux", args: ["--dir"] }), null);
  assert.equal(planLinuxPackaging({ platform: "darwin", args: [] }), null);
  assert.equal(planLinuxPackaging({ platform: "win32", args: [] }), null);
});

test("显式 --linux 未给口径时报错，不再静默走散件", () => {
  for (const args of [["--linux", "deb"], ["-l", "deb"], ["--linux=deb"], ["--linux", "AppImage"]]) {
    assert.throws(
      () => planLinuxPackaging({ platform: "linux", args }),
      /没指定打包口径[\s\S]*--layout=loose/,
      `显式目标必须报错：${args.join(" ")}`,
    );
  }
  // 分流口径本身也不能和显式目标组合（否则两轮目标重复）
  assert.throws(
    () => planLinuxPackaging({ platform: "linux", args: ["--linux", "deb", "--layout=split"] }),
    /layout=split 不能与显式 --linux 组合/,
  );
});

test("显式 loose 通道保留旧的单次散件行为", () => {
  assert.equal(planLinuxPackaging({ platform: "linux", args: ["--layout=loose"] }), null);
  assert.equal(planLinuxPackaging({ platform: "linux", args: ["--linux", "deb", "--layout=loose"] }), null);
  assert.equal(
    planLinuxPackaging({ platform: "linux", args: ["--linux", "deb"], env: { MOBILEWORK_LINUX_LAYOUT: "loose" } }),
    null,
    "环境变量同样能开旧行为，供排障",
  );
  // --layout 参数优先于环境变量
  assert.throws(
    () => planLinuxPackaging({
      platform: "linux",
      args: ["--linux", "deb", "--layout=split"],
      env: { MOBILEWORK_LINUX_LAYOUT: "loose" },
    }),
    /layout=split 不能与显式 --linux 组合/,
  );
});

test("显式 archives 口径只接受 deb/rpm，并合成单次压缩包构建", () => {
  const plan = planLinuxPackaging({ platform: "linux", args: ["--linux", "deb", "rpm", "--layout=archives"] });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].archives, true);
  assert.equal(plan[0].configFile, "electron-builder.generated.linux-packages.json");
  assert.deepEqual(plan[0].targetArgs, [], "目标已在透传参数里，不能重复追加");

  assert.throws(
    () => planLinuxPackaging({ platform: "linux", args: ["--layout=archives"] }),
    /需要显式 deb\/rpm 目标/,
  );
  assert.throws(
    () => planLinuxPackaging({ platform: "linux", args: ["--linux", "AppImage", "--layout=archives"] }),
    /只支持 deb\/rpm/,
  );
});

test("未知 --layout 值直接报错", () => {
  assert.throws(
    () => planLinuxPackaging({ platform: "linux", args: ["--layout=packed"] }),
    /--layout=packed 不支持/,
  );
});

test("split configs replace linux.extraResources instead of merging it", () => {
  const ymlConfig = {
    artifactName: "mobilework-${os}-${arch}-${version}.${ext}",
    extraMetadata: { name: "mobilework" },
    protocols: [{ name: "MobileWork", schemes: ["openwork"] }],
    mac: { extendInfo: { ExistingKey: "keep-me" } },
    linux: { extraResources: looseLinuxExtraResources() },
  };
  const overrides = {
    artifactName: "mobilework-${os}-${arch}-MW-V-test.${ext}",
    extraMetadata: { version: "2026.1.1" },
    protocols: [{ name: "MobileWork UAT", schemes: ["openwork-uat"] }],
    mac: { extendInfo: { CFBundleShortVersionString: "MW-V-test" } },
  };

  const appImage = buildLinuxPackagingConfig({ ymlConfig, overrides, archives: false });
  const packages = buildLinuxPackagingConfig({ ymlConfig, overrides, archives: true });

  // 覆盖语义与 extends(deepAssign) 一致：标量替换、对象递归合并、数组并集
  assert.equal(appImage.artifactName, overrides.artifactName);
  assert.deepEqual(appImage.extraMetadata, { name: "mobilework", version: "2026.1.1" });
  assert.deepEqual(appImage.mac.extendInfo, {
    ExistingKey: "keep-me",
    CFBundleShortVersionString: "MW-V-test",
  });
  // uat protocols 是「并集」进 prod scheme 之上的（extends 行为），不能变成替换
  assert.deepEqual(
    appImage.protocols.map((p) => p.schemes[0]),
    ["openwork", "openwork-uat"],
  );

  // AppImage 版保持散文件；deb/rpm 版换成压缩包，且不是两份拼在一起
  const appImageSidecars = appImage.linux.extraResources.find((e) => e.from === "resources/sidecars");
  assert.ok(appImageSidecars.filter.includes("python/**"));
  assert.ok(!appImage.linux.extraResources.some((e) => e.from === "resources/sidecar-archives"));

  const packagesSidecars = packages.linux.extraResources.find((e) => e.from === "resources/sidecars");
  assert.ok(!packagesSidecars.filter.includes("python/**"));
  assert.ok(!packages.linux.extraResources.some((e) => e.from === "resources/presets"));
  assert.ok(packages.linux.extraResources.some((e) => e.from === "resources/sidecar-archives"));
  assert.ok(packages.linux.extraResources.some((e) => e.from === "resources/resource-archives"));

  // 不得污染调用方的 ymlConfig（两轮共用同一份解析结果）
  const ymlSidecars = ymlConfig.linux.extraResources.find((e) => e.from === "resources/sidecars");
  assert.ok(ymlSidecars.filter.includes("python/**"));
});

test("Linux 单次与分流配置在所有架构均不携带录制器资源", () => {
  for (const archives of [false, true]) for (const arch of ["x64", "arm64", "ia32"]) {
    const config = buildLinuxPackagingConfig({
      ymlConfig: { linux: { extraResources: looseLinuxExtraResources() } },
      overrides: {}, archives, arch,
    });
    assert.equal(config.linux.extraResources.some((entry) => entry.to?.startsWith("sop-recorder")), false);
    if (archives) assert.ok(config.linux.extraResources.find((entry) => entry.to === "resource-archives").filter.every((pattern) => ["opencode-plugin-seed.*", "presets.*"].includes(pattern)));
  }
});


test("三平台使用实际 builder 文件过滤器排除残留录制器归档", async (t) => {
  const root = await mkdtemp(path.join(DESKTOP_ROOT, ".retired-resource-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  await mkdir(source);
  const expected = ["opencode-plugin-seed.7z", "opencode-plugin-seed.meta", "presets.tar.gz", "presets.meta"];
  for (const name of [...expected, "sop-recorder.7z", "sop-recorder.meta"]) await writeFile(path.join(source, name), "fixture");
  const yml = YAML.parse(readFileSync(path.join(DESKTOP_ROOT, "electron-builder.yml"), "utf8"));
  const resources = {
    mac: yml.mac.extraResources,
    win: yml.win.extraResources,
    linux: deriveLinuxArchiveExtraResources(yml.linux.extraResources),
  };
  for (const [platform, entries] of Object.entries(resources)) {
    const entry = entries.find((value) => value.to === "resource-archives");
    const destination = path.join(root, platform);
    await copyFiles([new FileMatcher(source, destination, (value) => value, entry.filter)], null, false);
    assert.deepEqual((await readdir(destination)).sort(), expected.sort(), platform);
  }
});
