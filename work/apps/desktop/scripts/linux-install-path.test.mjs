import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const libraryRequire = createRequire(builderRequire.resolve("app-builder-lib/package.json"));
const { LinuxTargetHelper } = libraryRequire("./out/targets/LinuxTargetHelper.js");
const { default: FpmTarget } = libraryRequire("./out/targets/FpmTarget.js");
const { Arch } = libraryRequire("builder-util");
const { AppInfo } = libraryRequire("./out/appInfo.js");
const { resolveAppIdentity, linuxInstallDir, electronBuilderIdentityOverrides } = require("../electron/app-identity.cjs");

test("the real identity derives the G-column Linux install, program and command names", async () => {
  for (const [environment, installDir, program, command, packageName] of [
    ["prod", "/opt/CMCC/MobileWork", "mobilework", "MobileWork", "com.chinamobile.mobilework"],
    ["uat", "/opt/CMCC/MobileWork-UAT", "mobilework-uat", "MobileWork-UAT", "com.chinamobile.mobilework.uat"],
  ]) {
    const identity = resolveAppIdentity({ buildEnv: environment });
    const config = electronBuilderIdentityOverrides(identity, "MW-V1.0.1");
    assert.ok(config);
    const metadata = { name: identity.packageName, version: "1.0.0", ...config.extraMetadata };
    const appInfo = new AppInfo({ metadata, config }, null, config.linux);
    const packager = {
      appInfo,
      info: { metadata },
      executableName: program,
      fileAssociations: [],
      platformSpecificBuildOptions: { category: "Office" },
      config: { protocols: config.protocols },
    };
    const helper = new LinuxTargetHelper(packager);
    assert.equal(appInfo.productFilename, program);
    assert.equal(helper.installDir, installDir);
    assert.equal(helper.commandName, command);
    assert.equal(appInfo.productName, identity.productName);
    assert.equal(config.deb.packageName, packageName);
    assert.equal(linuxInstallDir(identity), installDir);
    const desktop = await helper.computeDesktopEntry({ category: "Office" });
    assert.ok(desktop.includes(`Exec=${installDir}/${program} %U`));
    assert.match(desktop, new RegExp(`^Icon=${program}$`, "m"));
  }
});

function makePackager({ installDir = "CMCC/MobileWork-UAT", commandName = "MobileWork-UAT", program = "mobilework-uat" } = {}) {
  return {
    appInfo: {
      productFilename: program,
      sanitizedProductName: "MobileWork_UAT",
      productName: "MobileWork_UAT",
      description: "MobileWork desktop",
      version: "1.0.0",
      linuxPackageName: "mobilework-public-uat",
      computePackageUrl: async () => "https://example.invalid/mobilework",
    },
    info: { metadata: { mobileworkLinux: { installDir, commandName } } },
    executableName: program,
    fileAssociations: [],
    platformSpecificBuildOptions: { category: "Office" },
    config: { protocols: [{ schemes: ["mobilework-uat"] }] },
  };
}

test("多段安装目录和小写程序名共同组成 Exec", async () => {
  const helper = new LinuxTargetHelper(makePackager());
  assert.equal(helper.installDir, "/opt/CMCC/MobileWork-UAT");
  const desktop = await helper.computeDesktopEntry({ category: "Office" });
  assert.match(desktop, /^Name=MobileWork_UAT$/m);
  assert.match(desktop, /^Exec=\/opt\/CMCC\/MobileWork-UAT\/mobilework-uat %U$/m);
  assert.match(desktop, /x-scheme-handler\/mobilework-uat/);
});

test("unsafe installation directories fail before producing a desktop entry", () => {
  for (const installDir of ["", ".", "..", "CMCC MobileWork", "CMCC\tMobileWork", "CMCC\nMobileWork", "../MobileWork", "CMCC/../x", "CMCC//x", "CMCC/", "/CMCC/x", "a\\b", null]) {
    assert.throws(() => new LinuxTargetHelper(makePackager({ installDir })), /Linux installation directory/, String(installDir));
  }
});

test("unsafe command names fail before producing a package", () => {
  for (const commandName of ["", ".", "..", "Mobile Work", "a/b", "a\\b", null]) {
    assert.throws(() => new LinuxTargetHelper(makePackager({ commandName })), /Linux command name/, String(commandName));
  }
});

test("missing Linux identity metadata fails instead of guessing a path", () => {
  const packager = makePackager();
  packager.info.metadata = {};
  assert.throws(() => new LinuxTargetHelper(packager), /Linux installation directory/);
});

for (const format of ["deb", "rpm"]) {
  test(`${format} FPM destination, generated scripts and desktop entry share the validated path`, async () => {
    await mkdir(path.resolve(".codex-artifacts"), { recursive: true });
    const work = await mkdtemp(path.join(path.resolve(".codex-artifacts"), "linux-path-"));
    try {
      const template = path.join(work, "hook.tpl");
      await writeFile(template, 'install="${installDir}"\ncommand="${commandName}"\nexecutable="${executable}"\n');
      const packager = makePackager();
      let index = 0;
      packager.projectDir = work;
      packager.platformSpecificBuildOptions = { category: "Office", afterInstall: template, afterRemove: template };
      packager.config[format] = { packageName: "com.chinamobile.mobilework.uat" };
      packager.info = {
        metadata: {
          author: { name: "MobileWork", email: "test@example.invalid" },
          mobileworkLinux: { installDir: "CMCC/MobileWork-UAT", commandName: "MobileWork-UAT" },
        },
        tempDirManager: { getTempFile: async () => path.join(work, `hook-${index++}`) },
        callArtifactBuildStarted: async () => {},
      };
      packager.getTempFile = async () => path.join(work, `desktop-${index++}`);
      packager.expandArtifactNamePattern = () => `test.${format}`;
      let generated;
      packager.packagerOptions = { effectiveOptionComputed: async (value) => { generated = value; return true; } };
      const helper = new LinuxTargetHelper(packager);
      Object.defineProperty(helper, "icons", { value: Promise.resolve([{ file: path.join(work, "256x256.png"), size: 256 }]) });
      Object.defineProperty(helper, "mimeTypeFiles", { value: Promise.resolve(null) });
      const target = new FpmTarget(format, packager, helper, work);
      target.supportsAutoUpdate = () => false;
      await target.build(path.join(work, "app"), Arch.x64);
      const [args, desktopPath] = generated;
      assert.ok(args.includes(`${path.join(work, "app")}/=/opt/CMCC/MobileWork-UAT`));
      assert.match(await readFile(desktopPath, "utf8"), /^Exec=\/opt\/CMCC\/MobileWork-UAT\/mobilework-uat %U$/m);
      const iconDest = (name) => `${path.join(work, "256x256.png")}=/usr/share/icons/hicolor/256x256/apps/${name}.png`;
      assert.ok(args.includes(iconDest("mobilework-uat")), "按程序名的图标");
      assert.ok(args.includes(iconDest("com.chinamobile.mobilework.uat")), "按 Debian 包名的包内图标别名");
      for (const flag of ["--after-install", "--after-remove"]) {
        const script = await readFile(args[args.indexOf(flag) + 1], "utf8");
        assert.match(script, /^install="\/opt\/CMCC\/MobileWork-UAT"$/m);
        assert.match(script, /^command="MobileWork-UAT"$/m);
        assert.match(script, /^executable="mobilework-uat"$/m);
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}

test("包名和程序名相同时不重复映射图标", async () => {
  await mkdir(path.resolve(".codex-artifacts"), { recursive: true });
  const work = await mkdtemp(path.join(path.resolve(".codex-artifacts"), "linux-icon-"));
  try {
    const template = path.join(work, "hook.tpl");
    await writeFile(template, "#!/bin/sh\n");
    const packager = makePackager({ program: "mobilework" });
    let index = 0;
    packager.projectDir = work;
    packager.platformSpecificBuildOptions = { category: "Office", afterInstall: template, afterRemove: template };
    packager.config.deb = { packageName: "mobilework" };
    Object.assign(packager.info, {
      metadata: { ...packager.info.metadata, author: { name: "MobileWork", email: "test@example.invalid" } },
      tempDirManager: { getTempFile: async () => path.join(work, `hook-${index++}`) },
      callArtifactBuildStarted: async () => {},
    });
    packager.getTempFile = async () => path.join(work, `desktop-${index++}`);
    packager.expandArtifactNamePattern = () => "test.deb";
    let generated;
    packager.packagerOptions = { effectiveOptionComputed: async (value) => { generated = value; return true; } };
    const helper = new LinuxTargetHelper(packager);
    Object.defineProperty(helper, "icons", { value: Promise.resolve([{ file: path.join(work, "256x256.png"), size: 256 }]) });
    Object.defineProperty(helper, "mimeTypeFiles", { value: Promise.resolve(null) });
    const target = new FpmTarget("deb", packager, helper, work);
    target.supportsAutoUpdate = () => false;
    await target.build(path.join(work, "app"), Arch.x64);
    assert.equal(generated[0].filter((arg) => arg.includes("/usr/share/icons/")).length, 1);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
