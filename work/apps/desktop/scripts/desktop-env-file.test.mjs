import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  PACKAGED_ENV_FILENAME,
  desktopEnvCandidates,
  normalizeEnvName,
  packagedDesktopEnvCandidates,
  readDesktopEnv,
  readDesktopEnvFile,
  resolveDesktopEnvFile,
  resolvePackagedDesktopEnvFile,
} = require("./desktop-env-file.cjs");

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = resolve(SCRIPT_DIR, "..");

/** 建一个临时 desktopRoot 夹具目录；用例结束删除。 */
function fixtureRoot(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "mobilework-desktop-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(root, name), content, "utf8");
  }
  return root;
}

function basenameOf(filePath) {
  return filePath ? filePath.split(/[/\\]/).pop() : null;
}

describe("normalizeEnvName", () => {
  it("空值取缺省 uat，大小写归一", () => {
    assert.equal(normalizeEnvName(undefined), "uat");
    assert.equal(normalizeEnvName(""), "uat");
    assert.equal(normalizeEnvName(" UAT "), "uat");
    assert.equal(normalizeEnvName("prod"), "prod");
  });

  it("非法环境名抛错（打包脚本据此 fail fast）", () => {
    assert.throws(() => normalizeEnvName("sit"), /不支持/);
  });
});

describe("dev 口径（个人覆盖可用）", () => {
  it("uat：.env.uat.local 优先，其次 .env.uat", () => {
    assert.deepEqual(
      desktopEnvCandidates("uat", "/desktop").map(basenameOf),
      [".env.uat.local", ".env.uat"],
    );
  });

  it("prod：.env.prod.local → .env.prod → .env.demo.local", () => {
    assert.deepEqual(
      desktopEnvCandidates("prod", "/desktop").map(basenameOf),
      [".env.prod.local", ".env.prod", PACKAGED_ENV_FILENAME],
    );
  });

  it("存在个人覆盖时选个人覆盖（dev 行为保持不变）", (t) => {
    const root = fixtureRoot(t, {
      ".env.uat": "CMCC_BASE=http://base.example\n",
      ".env.uat.local": "CMCC_BASE=http://local.example\n",
    });
    const resolved = resolveDesktopEnvFile("uat", root);
    assert.equal(basenameOf(resolved.path), ".env.uat.local");
    assert.equal(readDesktopEnv("uat", root).CMCC_BASE, "http://local.example");
  });
});

describe("打包口径（只认仓库受控基线）", () => {
  it("候选文件里永远没有 .env.<env>.local", () => {
    for (const env of ["uat", "prod"]) {
      const names = packagedDesktopEnvCandidates(env, "/desktop").map(basenameOf);
      assert.equal(names.includes(`.env.${env}.local`), false);
      assert.deepEqual(names.filter((name) => name.endsWith(".local")), env === "prod" ? [PACKAGED_ENV_FILENAME] : []);
    }
  });

  it("uat 只认 .env.uat；prod 是 .env.prod → .env.demo.local 回落", () => {
    assert.deepEqual(
      packagedDesktopEnvCandidates("uat", "/desktop").map(basenameOf),
      [".env.uat"],
    );
    assert.deepEqual(
      packagedDesktopEnvCandidates("prod", "/desktop").map(basenameOf),
      [".env.prod", PACKAGED_ENV_FILENAME],
    );
  });

  it("存在个人覆盖时仍只选仓库基线", (t) => {
    const root = fixtureRoot(t, {
      ".env.uat": "CMCC_BASE=http://base.example\n",
      ".env.uat.local": "CMCC_BASE=http://personal.example\n",
      ".env.prod": "CMCC_BASE=http://prod.example\n",
      ".env.prod.local": "CMCC_BASE=http://prod-personal.example\n",
    });
    const uat = resolvePackagedDesktopEnvFile("uat", root);
    assert.equal(basenameOf(uat.path), ".env.uat");
    assert.equal(readDesktopEnvFile(uat.path).CMCC_BASE, "http://base.example");
    const prod = resolvePackagedDesktopEnvFile("prod", root);
    assert.equal(basenameOf(prod.path), ".env.prod");
    assert.equal(readDesktopEnvFile(prod.path).CMCC_BASE, "http://prod.example");
  });

  it("只有个人覆盖时打包解析不到配置（绝不回落到 .local）", (t) => {
    const root = fixtureRoot(t, { ".env.uat.local": "CMCC_BASE=http://personal.example\n" });
    assert.equal(resolvePackagedDesktopEnvFile("uat", root).path, null);
  });

  it("prod 保留 .env.demo.local 向后兼容回落；uat 不回落", (t) => {
    const root = fixtureRoot(t, { [PACKAGED_ENV_FILENAME]: "CMCC_BASE=http://prod.example\n" });
    assert.equal(basenameOf(resolvePackagedDesktopEnvFile("prod", root).path), PACKAGED_ENV_FILENAME);
    assert.equal(resolvePackagedDesktopEnvFile("uat", root).path, null);
  });

  it("仓库真实目录：打包解析到入库的 .env.uat / .env.prod，不读环境对应的 .local 覆盖", () => {
    const uat = resolvePackagedDesktopEnvFile("uat", DESKTOP_ROOT);
    assert.equal(basenameOf(uat.path), ".env.uat");
    const prod = resolvePackagedDesktopEnvFile("prod", DESKTOP_ROOT);
    assert.equal(basenameOf(prod.path), ".env.prod");
    for (const resolved of [uat, prod]) {
      assert.equal(
        resolved.candidates.some((candidate) => basenameOf(candidate) === `.env.${resolved.env}.local`),
        false,
      );
    }
  });
});

describe("readDesktopEnvFile", () => {
  it("解析注释/引号/空值/非法键，语义与 demo-env 一致", (t) => {
    const root = fixtureRoot(t, {
      ".env.uat": [
        "# comment",
        "PLAIN=value",
        'QUOTED="quoted value"',
        "SINGLE='single value'",
        "EMPTY=",
        "invalid-key=ignored",
        "TRIMMED=  padded  ",
        "",
      ].join("\n"),
    });
    assert.deepEqual(readDesktopEnvFile(join(root, ".env.uat")), {
      PLAIN: "value",
      QUOTED: "quoted value",
      SINGLE: "single value",
      TRIMMED: "padded",
    });
  });

  it("文件缺失返回空对象", () => {
    assert.deepEqual(readDesktopEnvFile(join(tmpdir(), "mobilework-definitely-missing.env")), {});
    assert.deepEqual(readDesktopEnvFile(null), {});
  });
});

describe("打包/dev 解析分离的接线守卫", () => {
  const read = (file) => readFileSync(resolve(SCRIPT_DIR, file), "utf8");

  it("electron-build.mjs 与 electron-after-pack.cjs 用打包 resolver", () => {
    for (const file of ["electron-build.mjs", "electron-after-pack.cjs"]) {
      const source = read(file);
      assert.match(source, /resolvePackagedDesktopEnvFile/, `${file} 未使用打包 resolver`);
      assert.doesNotMatch(source, /\bresolveDesktopEnvFile\(/, `${file} 仍在用 dev resolver`);
      assert.doesNotMatch(source, /\breadDesktopEnv\(/, `${file} 仍在用 dev 解析读取`);
    }
  });

  it("electron-dev.mjs 仍用 dev resolver（个人覆盖只服务 dev）", () => {
    const source = read("electron-dev.mjs");
    assert.match(source, /resolveDesktopEnvFile/);
    assert.doesNotMatch(source, /resolvePackagedDesktopEnvFile/);
  });

  it("Electron 主进程 dev 分支的内联优先级保持原样", () => {
    const source = readFileSync(resolve(SCRIPT_DIR, "../electron/demo-env.mjs"), "utf8");
    assert.match(source, /\.env\.uat\.local/);
    assert.match(source, /\.env\.prod\.local/);
  });
});
