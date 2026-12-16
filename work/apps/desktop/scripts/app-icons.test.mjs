// 应用 / 安装包 / 网页图标的完整性自检：防止「只替换了一部分」的历史坑。
//
// 校验项：
//   1. 正式版三件套、dev 角标套、uat 角标套、网页图标文件齐全且尺寸符合规范；
//   2. dev 橙、uat 紫的丝带角标真实存在，正式版没有串色；
//   3. .ico 分档齐全（16/24/32/48/64/128/256），.icns 分档齐全（10 档）；
//   4. 三套图标互不相同（没有漏换其中一套）；
//   5. 网页图标与正式版图标同源（字节一致），避免两处分别维护后漂移。
//
// Run: node --test apps/desktop/scripts/app-icons.test.mjs
// 也可：pnpm --filter @mobilework/desktop test:app-icons

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(HERE, "..");
const ICONS_DIR = path.join(DESKTOP_ROOT, "resources", "icons");
const APP_PUBLIC_DIR = path.resolve(DESKTOP_ROOT, "..", "app", "public");

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const BADGES = {
  dev: { color: "#FA541C", rgb: [0xfa, 0x54, 0x1c] },
  uat: { color: "#722ED1", rgb: [0x72, 0x2e, 0xd1] },
};

function readPngSize(file) {
  const buffer = readFileSync(file);
  assert.equal(buffer.subarray(1, 4).toString(), "PNG", `${file} 不是 PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** 解析 PNG 内嵌 .ico 的分档表。 */
function readIcoEntries(file) {
  const buffer = readFileSync(file);
  assert.equal(buffer.readUInt16LE(0), 0, `${file} reserved`);
  assert.equal(buffer.readUInt16LE(2), 1, `${file} 不是 icon`);
  const count = buffer.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 16;
    const width = buffer.readUInt8(base);
    const imageSize = buffer.readUInt32LE(base + 8);
    const imageOffset = buffer.readUInt32LE(base + 12);
    entries.push({
      size: width === 0 ? 256 : width,
      data: buffer.subarray(imageOffset, imageOffset + imageSize),
    });
  }
  return entries;
}

async function loadJimp() {
  const pnpmDir = path.resolve(DESKTOP_ROOT, "..", "..", "node_modules", ".pnpm");
  const fromStore = existsSync(pnpmDir)
    ? readdirSync(pnpmDir)
        .filter((name) => name.startsWith("jimp@"))
        .sort()
        .reverse()
        .map((name) => path.join(pnpmDir, name, "node_modules", "jimp", "dist", "esm", "index.js"))
    : [];
  const candidates = [
    path.resolve(DESKTOP_ROOT, "..", "..", "node_modules/jimp/dist/esm/index.js"),
    ...fromStore,
  ];
  for (const candidate of candidates) {
    try {
      const mod = await import(pathToFileURL(candidate).href);
      if (mod?.Jimp) return mod.Jimp;
    } catch {
      /* try next */
    }
  }
  throw new Error("jimp not found in node_modules（pnpm install 后重试）");
}

/** 统计右上角丝带区域内与期望颜色接近的不透明像素数。 */
async function countBadgePixels(file, expectedRgb) {
  const Jimp = await loadJimp();
  const image = await Jimp.read(file);
  const { data, width, height } = image.bitmap;
  let count = 0;
  for (let y = 0; y < height * 0.3; y += 1) {
    for (let x = Math.floor(width * 0.6); x < width; x += 1) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a < 200) continue;
      if (Math.abs(r - expectedRgb[0]) <= 24 && Math.abs(g - expectedRgb[1]) <= 24 && Math.abs(b - expectedRgb[2]) <= 24) {
        count += 1;
      }
    }
  }
  return count;
}

const ICNS_ENTRIES = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];

/** 用 iconutil 展开 .icns 到临时 iconset，执行回调后清理。 */
function withIconSet(icnsFile, fn) {
  const workDir = mkdtempSync(path.join(ICONS_DIR, ".test-icns-"));
  try {
    const iconsetDir = path.join(workDir, "app.iconset");
    execFileSync("iconutil", ["-c", "iconset", icnsFile, "-o", iconsetDir], { stdio: "pipe" });
    return fn(iconsetDir);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("正式版三件套齐全且符合平台外形规范", () => {
  assert.deepEqual(readPngSize(path.join(ICONS_DIR, "icon.png")), { width: 256, height: 256 });
  const entries = readIcoEntries(path.join(ICONS_DIR, "icon.ico"));
  assert.deepEqual(entries.map((entry) => entry.size), ICO_SIZES);
  assert.equal(readFileSync(path.join(ICONS_DIR, "icon.icns")).subarray(0, 4).toString(), "icns");

  assert.deepEqual(readPngSize(path.join(ICONS_DIR, "icon-source.png")), { width: 332, height: 332 });
});

test("dev 角标套齐全且带橙色 DEV 丝带", async () => {
  const devDir = path.join(ICONS_DIR, "dev");
  for (const file of ["icon.png", "icon-dev.icns", "128x128.png", "128x128@2x.png", "32x32.png"]) {
    assert.ok(readdirSync(devDir).includes(file), `缺少 dev/${file}`);
  }
  assert.deepEqual(readPngSize(path.join(devDir, "icon.png")), { width: 256, height: 256 });
  assert.deepEqual(readPngSize(path.join(devDir, "128x128@2x.png")), { width: 256, height: 256 });
  assert.deepEqual(readPngSize(path.join(devDir, "128x128.png")), { width: 128, height: 128 });
  assert.deepEqual(readPngSize(path.join(devDir, "32x32.png")), { width: 32, height: 32 });
  assert.equal(readFileSync(path.join(devDir, "icon-dev.icns")).subarray(0, 4).toString(), "icns");

  for (const file of ["icon.png", "128x128@2x.png", "128x128.png", "32x32.png"]) {
    const pixels = await countBadgePixels(path.join(devDir, file), BADGES.dev.rgb);
    assert.ok(pixels > 20, `dev/${file} 没有 DEV 橙色丝带（匹配像素 ${pixels}）`);
  }
});

test("uat 角标三件套齐全且带紫色 UAT 丝带", async () => {
  const uatDir = path.join(ICONS_DIR, "uat");
  for (const file of ["icon.png", "icon.icns", "icon.ico"]) {
    assert.ok(readdirSync(uatDir).includes(file), `缺少 uat/${file}`);
  }
  assert.deepEqual(readPngSize(path.join(uatDir, "icon.png")), { width: 256, height: 256 });
  const entries = readIcoEntries(path.join(uatDir, "icon.ico"));
  assert.deepEqual(entries.map((entry) => entry.size), ICO_SIZES);
  assert.equal(readFileSync(path.join(uatDir, "icon.icns")).subarray(0, 4).toString(), "icns");

  const pixels = await countBadgePixels(path.join(uatDir, "icon.png"), BADGES.uat.rgb);
  assert.ok(pixels > 100, `uat/icon.png 没有 UAT 紫色丝带（匹配像素 ${pixels}）`);
  for (const entry of entries) {
    assert.ok(
      (await countBadgePixelsFromIcoEntry(entry.data, BADGES.uat.rgb)) > 0,
      `uat/icon.ico 的 ${entry.size}px 档没有 UAT 紫色丝带`,
    );
  }
});

/** 直接对 .ico 里的某档 PNG 数据做角标颜色统计。 */
async function countBadgePixelsFromIcoEntry(pngBuffer, expectedRgb) {
  const Jimp = await loadJimp();
  const image = await Jimp.read(pngBuffer);
  const { data, width, height } = image.bitmap;
  let count = 0;
  for (let y = 0; y < height * 0.4; y += 1) {
    for (let x = Math.floor(width * 0.55); x < width; x += 1) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a < 200) continue;
      if (Math.abs(r - expectedRgb[0]) <= 30 && Math.abs(g - expectedRgb[1]) <= 30 && Math.abs(b - expectedRgb[2]) <= 30) {
        count += 1;
      }
    }
  }
  return count;
}

test("正式版图标没有混入环境角标的颜色", async () => {
  assert.equal(await countBadgePixels(path.join(ICONS_DIR, "icon.png"), BADGES.uat.rgb), 0);
  assert.equal(await countBadgePixels(path.join(ICONS_DIR, "icon.png"), BADGES.dev.rgb), 0);
});

test("三套图标互不相同，没有漏换其中一套", () => {
  const prod = sha256(path.join(ICONS_DIR, "icon.png"));
  const dev = sha256(path.join(ICONS_DIR, "dev", "icon.png"));
  const uat = sha256(path.join(ICONS_DIR, "uat", "icon.png"));
  assert.notEqual(prod, dev, "dev 图标与正式版完全相同");
  assert.notEqual(prod, uat, "uat 图标与正式版完全相同");
  assert.notEqual(dev, uat, "dev 与 uat 图标完全相同");
});

test("网页图标齐全，且与正式版图标同源", () => {
  assert.deepEqual(readPngSize(path.join(APP_PUBLIC_DIR, "mobilework-logo.png")), { width: 256, height: 256 });
  assert.deepEqual(readPngSize(path.join(APP_PUBLIC_DIR, "favicon-32x32.png")), { width: 32, height: 32 });
  assert.deepEqual(readPngSize(path.join(APP_PUBLIC_DIR, "favicon-16x16.png")), { width: 16, height: 16 });
  assert.deepEqual(readPngSize(path.join(APP_PUBLIC_DIR, "apple-touch-icon.png")), { width: 180, height: 180 });

  assert.equal(
    sha256(path.join(APP_PUBLIC_DIR, "mobilework-logo.png")),
    sha256(path.join(ICONS_DIR, "icon.png")),
    "网页 mobilework-logo.png 与正式版 icon.png 不同源",
  );
  const icoEntries = readIcoEntries(path.join(ICONS_DIR, "icon.ico"));
  const bySize = new Map(icoEntries.map((entry) => [entry.size, entry.data]));
  assert.deepEqual(readFileSync(path.join(APP_PUBLIC_DIR, "favicon-32x32.png")), bySize.get(32));
  assert.deepEqual(readFileSync(path.join(APP_PUBLIC_DIR, "favicon-16x16.png")), bySize.get(16));
});

test("技能创建器的产品 mark 与正式版图标同源，清单 sha/bytes 同步", () => {
  const skillRoot = path.join(DESKTOP_ROOT, "resources", "presets", "skills", "mobilework-skill-creator");
  const productMark = path.join(skillRoot, "assets", "mobilework-product-icon.png");
  assert.equal(
    sha256(productMark),
    sha256(path.join(ICONS_DIR, "icon.png")),
    "技能创建器的 mobilework-product-icon.png 与正式版 icon.png 不同源",
  );
  const manifest = JSON.parse(readFileSync(path.join(skillRoot, "SOURCE-MANIFEST.json"), "utf8"));
  const entry = manifest.files["assets/mobilework-product-icon.png"];
  assert.equal(entry.sha256, sha256(productMark), "SOURCE-MANIFEST.json 的 sha256 未同步");
  assert.equal(entry.bytes, readFileSync(productMark).length, "SOURCE-MANIFEST.json 的 bytes 未同步");
  const provenance = JSON.parse(readFileSync(path.join(skillRoot, "provenance.json"), "utf8"));
  const provenanceEntry = provenance.header_brand_assets.find(
    (item) => item.path === "assets/mobilework-product-icon.png",
  );
  assert.ok(provenanceEntry, "provenance.json 缺少产品 mark 条目");
  assert.equal(provenanceEntry.sha256, sha256(productMark), "provenance.json 的 sha256 未同步");
});

test("icns 分档齐全（仅 macOS 可解析）", (t) => {
  if (process.platform !== "darwin") {
    t.skip("iconutil 仅 macOS 可用");
    return;
  }
  const icnsFiles = [
    path.join(ICONS_DIR, "icon.icns"),
    path.join(ICONS_DIR, "dev", "icon-dev.icns"),
    path.join(ICONS_DIR, "uat", "icon.icns"),
  ];
  for (const file of icnsFiles) {
    withIconSet(file, (iconsetDir) => {
      for (const [fileName, expectedSize] of ICNS_ENTRIES) {
        const { width, height } = readPngSize(path.join(iconsetDir, fileName));
        assert.equal(width, expectedSize, `${file} 的 ${fileName} 宽度不对`);
        assert.equal(height, expectedSize, `${file} 的 ${fileName} 高度不对`);
      }
    });
  }
});
