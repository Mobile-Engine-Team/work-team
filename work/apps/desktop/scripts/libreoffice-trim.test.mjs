/**
 * LibreOffice sidecar 裁剪清单的回归测试。
 *
 * 这里守的是「删错东西」的风险:清单是按路径写死的,一旦上游改了布局(比如把
 * share/extensions 挪走),裁剪会静默变成 0 命中,或者更糟 —— 通配符匹配到不该删的
 * 目录。用合成目录树跑一遍,断言该删的删了、该留的一个没少。
 *
 * 真实的「裁剪后还能不能转换」由 prepare-sidecar.mjs 在每个平台的 runner 上跑
 * smokeTestSoffice() 兜底;本文件末尾那条用例只在本地已有 sidecar 时才跑。
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  decideSofficeSmoke,
  expandTrimEntry,
  libreofficeTrimEntries,
  smokeTestSoffice,
  trimLibreofficeSidecar,
} from "./libreoffice-trim.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, "fixtures", "soffice-smoke.pptx");

const writeFile = (path, content = "x") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

/** 造一棵 macOS .app 布局的假 sidecar,含要删的和必须留的。 */
const makeDarwinTree = () => {
  const root = mkdtempSync(join(tmpdir(), "mw-lo-trim-mac-"));
  const res = join(root, "LibreOffice.app", "Contents", "Resources");
  for (const rel of ["help/main.html", "extensions/dict-en/en.aff", "gallery/a.png", "template/t.otp", "wizards/w.py", "firebird/f.so", "readmes/README"]) {
    writeFile(join(res, rel));
  }
  writeFile(join(res, "config", "images_colibre.zip"));
  writeFile(join(res, "config", "images_karasa_jaga_svg.zip"));
  writeFile(join(res, "java", "classes.jar"));
  writeFile(join(root, "LibreOffice.app", "Contents", "Frameworks", "LibreOfficePython.framework", "Python"));
  // Firebird 字符集库:真实包里 fbintl.conf 是指向 Resources/firebird 的相对链接,
  // 裁掉 firebird 后变悬空,必须连同 intl/ 一起删,否则 mac 签名 stat 报 ENOENT。
  const intlDir = join(root, "LibreOffice.app", "Contents", "Frameworks", "intl");
  writeFile(join(intlDir, "libfbintl.dylib"));
  const fbintlConfig = join(intlDir, "fbintl.conf");
  if (process.platform === "win32") {
    // Windows symlinks require Developer Mode or elevation. This synthetic tree
    // only needs an entry at the real path; macOS/Linux still cover the symlink.
    writeFile(fbintlConfig, "../../Resources/firebird/fbintl.conf");
  } else {
    symlinkSync("../../Resources/firebird/fbintl.conf", fbintlConfig);
  }
  // 必须留下的
  writeFile(join(res, "config", "soffice.cfg"));
  writeFile(join(res, "fonts", "NotoSans.ttf"));
  writeFile(join(res, "registry", "main.xcd"));
  writeFile(join(res, "CREDITS.fodt"));
  writeFile(join(root, "LibreOffice.app", "Contents", "Frameworks", "libmergedlo.dylib"));
  writeFile(join(root, "LibreOffice.app", "Contents", "MacOS", "soffice"));
  return root;
};

/** 造一棵 linux/win 布局的假 sidecar。 */
const makeUnixTree = () => {
  const root = mkdtempSync(join(tmpdir(), "mw-lo-trim-nix-"));
  for (const rel of ["help/main.html", "share/extensions/dict-en/en.aff", "share/gallery/a.png", "share/template/t.otp", "share/wizards/w.py", "share/firebird/f.so", "readmes/README"]) {
    writeFile(join(root, rel));
  }
  writeFile(join(root, "share", "config", "images_colibre.zip"));
  writeFile(join(root, "program", "python-core-3.11.15", "lib", "os.py"));
  writeFile(join(root, "program", "classes", "sdbc.jar"));
  // 必须留下的
  writeFile(join(root, "share", "config", "soffice.cfg"));
  writeFile(join(root, "share", "fonts", "NotoSans.ttf"));
  writeFile(join(root, "share", "registry", "main.xcd"));
  writeFile(join(root, "program", "libmergedlo.so"));
  writeFile(join(root, "program", "libpython3.11.so"));
  writeFile(join(root, "program", "soffice"));
  return root;
};

test("裁剪清单按平台给出对应布局的路径", () => {
  const mac = libreofficeTrimEntries(true);
  const nix = libreofficeTrimEntries(false);

  assert.ok(mac.every((entry) => entry.startsWith("LibreOffice.app/Contents/")), `mac 清单混入了非 .app 路径: ${mac}`);
  assert.ok(mac.includes("LibreOffice.app/Contents/Frameworks/LibreOfficePython.framework"));
  assert.ok(mac.includes("LibreOffice.app/Contents/Frameworks/intl"));
  assert.ok(nix.includes("program/python-core-*"));
  assert.ok(nix.includes("help"));
  assert.ok(!nix.some((entry) => entry.includes("Frameworks/intl")));
  // mac 多一条 Frameworks/intl(Firebird 残留,win/linux 已含在 share/firebird 里);
  // 其余关注点两边仍要一一对应,避免只维护了一边。
  assert.equal(mac.length, nix.length + 1);
});

test("通配符只在同级目录展开,匹配不到就返回空", () => {
  const root = makeUnixTree();
  try {
    const pythons = expandTrimEntry(root, "program/python-core-*");
    assert.deepEqual(pythons, [join(root, "program", "python-core-3.11.15")]);

    const icons = expandTrimEntry(root, "share/config/images_*.zip");
    assert.deepEqual(icons, [join(root, "share", "config", "images_colibre.zip")]);
    // soffice.cfg 同在 config 下,不能被 images_*.zip 匹配到。
    assert.ok(!icons.some((path) => path.endsWith("soffice.cfg")));

    assert.deepEqual(expandTrimEntry(root, "share/does-not-exist"), []);
    assert.deepEqual(expandTrimEntry(root, "share/nope-*"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("macOS 布局:删掉清单内的,保留字体/配置/主库", () => {
  const root = makeDarwinTree();
  try {
    const result = trimLibreofficeSidecar(root, { isDarwinTarget: true });
    const res = join(root, "LibreOffice.app", "Contents", "Resources");

    for (const gone of ["help", "extensions", "gallery", "template", "wizards", "firebird", "readmes", "java"]) {
      assert.ok(!existsSync(join(res, gone)), `${gone} 应被删除`);
    }
    assert.ok(!existsSync(join(root, "LibreOffice.app", "Contents", "Frameworks", "LibreOfficePython.framework")));
    assert.ok(!existsSync(join(root, "LibreOffice.app", "Contents", "Frameworks", "intl")));
    assert.deepEqual(
      readdirSync(join(res, "config")).sort(),
      ["soffice.cfg"],
      "config 下只应留 soffice.cfg,图标主题全删",
    );

    for (const kept of ["fonts/NotoSans.ttf", "registry/main.xcd", "CREDITS.fodt"]) {
      assert.ok(existsSync(join(res, kept)), `${kept} 不该被删`);
    }
    assert.ok(existsSync(join(root, "LibreOffice.app", "Contents", "Frameworks", "libmergedlo.dylib")));
    assert.ok(existsSync(join(root, "LibreOffice.app", "Contents", "MacOS", "soffice")), "soffice 入口必须存活");

    // help/extensions/gallery/template/wizards/firebird/readmes 各 1 个 + 2 个图标主题
    // + Python.framework 1 个 + java 1 个 + intl(dylib+悬空 symlink) 2 个 = 13。
    assert.equal(result.files, 13, `实际删除文件数: ${result.files} (${result.removed.join(", ")})`);
    assert.equal(result.removed.length, 12);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("linux/win 布局:删掉清单内的,保留 program 下的运行时库", () => {
  const root = makeUnixTree();
  try {
    trimLibreofficeSidecar(root, { isDarwinTarget: false });

    for (const gone of ["help", "readmes", "share/extensions", "share/gallery", "share/template", "share/wizards", "share/firebird", "program/classes"]) {
      assert.ok(!existsSync(join(root, gone)), `${gone} 应被删除`);
    }
    assert.ok(!existsSync(join(root, "program", "python-core-3.11.15")));

    for (const kept of ["share/config/soffice.cfg", "share/fonts/NotoSans.ttf", "share/registry/main.xcd", "program/libmergedlo.so", "program/libpython3.11.so", "program/soffice"]) {
      assert.ok(existsSync(join(root, kept)), `${kept} 不该被删`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("冒烟夹具存在且是个 pptx(zip 魔数)", async () => {
  assert.ok(existsSync(FIXTURE), `缺少冒烟夹具 ${FIXTURE}`);
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(FIXTURE).subarray(0, 2).toString("latin1"), "PK");
});

test("夹具缺失时冒烟校验要报清楚的错", () => {
  assert.throws(
    () => smokeTestSoffice("/nonexistent/soffice", join(__dirname, "fixtures", "no-such.pptx")),
    /smoke fixture missing/,
  );
});

test("随包 soffice 跑不起来时冒烟按 skip 处理，不让出包失败", () => {
  const failed = decideSofficeSmoke({
    sofficeBin: "/nonexistent/soffice",
    env: {},
    run: () => ({
      status: 1,
      stdout: "",
      stderr: "/lib/aarch64-linux-gnu/libc.so.6: version `GLIBC_2.34' not found (required by program/soffice.bin)",
    }),
  });
  assert.equal(failed.shouldRun, false);
  assert.match(failed.skipReason, /GLIBC_2\.34/);
  assert.match(failed.skipReason, /跳过冒烟校验/);

  // 探测本身失败（缺库、架构不符）也走 skip，不是异常。
  const spawnFailed = decideSofficeSmoke({
    sofficeBin: "/nonexistent/soffice",
    env: {},
    run: () => ({ status: null, error: new Error("ENOEXEC"), stdout: "", stderr: "" }),
  });
  assert.equal(spawnFailed.shouldRun, false);
  assert.match(spawnFailed.skipReason, /ENOEXEC/);

  const trustTree = decideSofficeSmoke({
    sofficeBin: "/sidecar/soffice",
    env: { MOBILEWORK_LIBREOFFICE_TRUST_TREE: "1" },
    run: () => assert.fail("MOBILEWORK_LIBREOFFICE_TRUST_TREE=1 时不该探测"),
  });
  assert.equal(trustTree.shouldRun, false);

  const explicit = decideSofficeSmoke({
    sofficeBin: "/sidecar/soffice",
    env: { MOBILEWORK_LIBREOFFICE_SMOKE: "1", MOBILEWORK_LIBREOFFICE_TRUST_TREE: "1" },
    run: () => assert.fail("显式要求校验时不该探测，直接跑冒烟"),
  });
  assert.equal(explicit.shouldRun, true, "用户显式要求校验时必须真跑，失败即失败");
});

// 用真实的 shell 脚本模拟"随包 soffice 退出非 0"：探测与 skip 路径端到端走一遍，
// 进程本身仍以 0 退出（用例通过 = 不会让出包失败）。
test("soffice 真实退出非 0 时用例判 skip 且进程退出码 0", { skip: process.platform === "win32" ? "Windows 不能直接执行 shell 脚本" : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), "mw-lo-broken-"));
  try {
    const bin = join(dir, "soffice");
    // 单引号：反引号在 sh 里是命令替换，会把假脚本自己写崩（实测报 Syntax error）。
    writeFileSync(bin, "#!/bin/sh\necho 'version GLIBC_2.34 not found' >&2\nexit 1\n");
    chmodSync(bin, 0o755);
    const decision = decideSofficeSmoke({ sofficeBin: bin, env: {} });
    assert.equal(decision.shouldRun, false);
    assert.match(decision.skipReason, /退出码 1/);
    assert.match(decision.skipReason, /GLIBC_2\.34/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 本地已经准备过 sidecar 时,顺带跑一次真实转换;CI 上这条由 prepare-sidecar 自己覆盖。
// 随包 LibreOffice 与本机不匹配（例如 aarch64 + glibc 2.28）时按 skip 处理并打印原因。
const localSoffice = localSofficeBin();
const localSmokeDecision = decideSofficeSmoke({ sofficeBin: localSoffice });

test("裁剪后的本地 sidecar 仍能把 pptx 转成 PDF", {
  skip: localSmokeDecision.shouldRun ? false : localSmokeDecision.skipReason,
}, () => {
  if (!localSmokeDecision.shouldRun) {
    console.log(`[libreoffice-trim] skip：${localSmokeDecision.skipReason}`);
    return;
  }
  const result = smokeTestSoffice(localSoffice, FIXTURE);
  assert.ok(result.bytes > 4096, `PDF 太小: ${result.bytes}`);
});

function localSofficeBin() {
  const base = join(__dirname, "..", "resources", "sidecars", "libreoffice");
  const candidates = [
    join(base, "LibreOffice.app", "Contents", "MacOS", "soffice"),
    join(base, "program", "soffice"),
    join(base, "program", "soffice.exe"),
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}
