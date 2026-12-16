// One-shot（手动跑）：从设计源图生成 MobileWork 全套应用 / 安装包 / 网页图标。
//
// 图标是**提交进仓库的静态产物**，常规构建不会调用本脚本；只有换设计源图或加新环境
// 时手动重跑一次并把产物一并提交。平台外形规范与踩坑点见同目录 README.md。
//
// 输入：resources/icons/icon-source.png
//   方形设计源图（当前为 332×332）。源图四周的透明外边与投影会被裁掉，只取中间的
//   圆角卡片内容；拿到更高清源图时替换该文件重跑即可。
//
// 产物：
//   resources/icons/icon.icns | icon.png | icon.ico     正式版三件套
//   resources/icons/dev/*                               dev 运行时（橙 #FA541C「DEV」丝带）
//   resources/icons/uat/*                               uat 安装包（紫 #722ED1「UAT」丝带）
//   apps/app/public/mobilework-logo.png                 网页/浏览器图标（256）
//   apps/app/public/favicon-32x32.png、favicon-16x16.png
//   apps/app/public/apple-touch-icon.png（180）
//
// 依赖：macOS 自带的 iconutil（只有它能打 .icns）+ monorepo store 里的
// @napi-rs/canvas（只用于栅格化，不是 desktop 的直接依赖）。
//
// Run: node apps/desktop/scripts/build-app-icons.mjs
//      node apps/desktop/scripts/build-app-icons.mjs <源图路径>

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");
const ICONS_DIR = path.join(DESKTOP_ROOT, "resources", "icons");
const APP_PUBLIC_DIR = path.join(REPO_ROOT, "apps", "app", "public");
const SOURCE = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ICONS_DIR, "icon-source.png");

/** 源图里圆角卡片内容的 alpha 下限；更低的是四周的投影/抗锯齿，裁掉不要。 */
const SOURCE_CARD_ALPHA = 200;

// --- 角标外观：颜色刻意互不相同，扫一眼 Dock / 任务栏就能认出装的是哪套包 ----------
const ENV_BADGES = {
  dev: { label: "DEV", color: "#FA541C" }, // 橙（volcano）
  uat: { label: "UAT", color: "#722ED1" }, // 紫（purple）
};

// --- 角标几何（比例，相对「内容方块」边长；量自既有 dev/uat 图标）---------------------
const RIBBON_LEG_RATIO = 0.3847;
const TEXT_CENTER_RATIO = 0.176;
const FONT_SIZE_RATIO = 0.098;
const LETTER_SPACING_RATIO = 0.006;

// --- 两套外形规范（详见 README.md）--------------------------------------------------
/** macOS：1024 画布里内容内缩到 824 居中 + 185 圆角（苹果图标网格）。 */
const MAC_INSET_RATIO = 100 / 1024;
const MAC_RADIUS_RATIO = 185 / 1024;
/** Windows / Linux：铺满画布 + 0.2 圆角比。 */
const FULL_BLEED_INSET_RATIO = 0;
const FULL_BLEED_RADIUS_RATIO = 0.2;

/** .ico 里要打包的尺寸档。 */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
/** .icns iconset 的文件名 → 实际像素边长。 */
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

/**
 * @napi-rs/canvas 不是 desktop 的直接依赖，从 monorepo store 里按包名解析（不写死版本号，
 * 避免依赖升级后脚本像旧 build-env-icons.mjs 一样静默失效）。
 */
async function loadCanvas() {
  const pnpmDir = path.resolve(REPO_ROOT, "node_modules/.pnpm");
  const fromStore = existsSync(pnpmDir)
    ? readdirSync(pnpmDir)
        .filter((name) => name.startsWith("@napi-rs+canvas@"))
        .sort()
        .reverse()
        .map((name) => path.join(pnpmDir, name, "node_modules", "@napi-rs", "canvas", "index.js"))
    : [];
  const candidates = [
    path.resolve(REPO_ROOT, "node_modules/@napi-rs/canvas/index.js"),
    ...fromStore,
  ];
  for (const candidate of candidates) {
    try {
      const mod = await import(pathToFileURL(candidate).href);
      const exports = mod.default ?? mod;
      if (typeof exports.createCanvas === "function") return exports;
    } catch {
      /* try next */
    }
  }
  throw new Error("@napi-rs/canvas not found in node_modules（pnpm install 后重试）");
}

function registerFonts(GlobalFonts) {
  const candidates = ["/System/Library/Fonts/HelveticaNeue.ttc", "/System/Library/Fonts/Helvetica.ttc"];
  for (const fontPath of candidates) {
    try {
      GlobalFonts.registerFromPath(fontPath, "Helvetica Neue");
      return;
    } catch {
      /* try next */
    }
  }
}

/** 圆角矩形路径（不 fill / clip，由调用方决定）。 */
function roundRectPath(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** 找源图里圆角卡片内容的外接框（裁掉四周透明外边与投影）。 */
function findCardBox(createCanvas, source) {
  const canvas = createCanvas(source.width, source.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0);
  const { data } = ctx.getImageData(0, 0, source.width, source.height);
  let minX = source.width;
  let minY = source.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      if (data[(y * source.width + x) * 4 + 3] >= SOURCE_CARD_ALPHA) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || minX > maxX || minY > maxY) {
    throw new Error("源图里找不到不透明内容（icon-source.png 是否为空/全透明？）");
  }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * 渲染一张图标 PNG。
 * @param {number} size 画布边长（像素）
 * @param {{insetRatio:number,radiusRatio:number,badge?:{label:string,color:string}}} shape
 */
function renderIcon({ createCanvas, source, cardBox }, size, shape) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  const inset = size * shape.insetRatio;
  const box = size - inset * 2;
  const radius = size * shape.radiusRatio;

  // 白底圆角矩形：平台规范的外形，同时兜住源图卡片更小的圆角。
  roundRectPath(ctx, inset, inset, box, box, radius);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();

  // 把设计卡片画进内容方块。
  ctx.save();
  roundRectPath(ctx, inset, inset, box, box, radius);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    source,
    cardBox.x,
    cardBox.y,
    cardBox.width,
    cardBox.height,
    inset,
    inset,
    box,
    box,
  );
  ctx.restore();

  if (shape.badge) {
    drawBadge(ctx, { size, inset, box, radius, badge: shape.badge });
  }
  return canvas.toBuffer("image/png");
}

/** 右上角等腰直角三角形丝带 + 沿对角线旋转的环境名，整体被内容方块圆角裁切。 */
function drawBadge(ctx, { size, inset, box, radius, badge }) {
  const cornerX = size - inset;
  const cornerY = inset;
  const leg = box * RIBBON_LEG_RATIO;

  ctx.save();
  roundRectPath(ctx, inset, inset, box, box, radius);
  ctx.clip();

  ctx.fillStyle = badge.color;
  ctx.beginPath();
  ctx.moveTo(cornerX - leg, cornerY);
  ctx.lineTo(cornerX, cornerY);
  ctx.lineTo(cornerX, cornerY + leg);
  ctx.closePath();
  ctx.fill();

  const offset = (box * TEXT_CENTER_RATIO) / Math.SQRT2;
  const textX = cornerX - offset;
  const textY = cornerY + offset;
  ctx.translate(textX, textY);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `bold ${box * FONT_SIZE_RATIO}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.letterSpacing = `${box * LETTER_SPACING_RATIO}px`;
  ctx.fillText(badge.label, 0, 0);
  ctx.restore();
}

/** 组装 PNG-embedded .ico（Vista+ 格式）。 */
function buildIco(pngs) {
  const count = pngs.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  const body = [];
  pngs.forEach((entry, i) => {
    const { size, data } = entry;
    const b = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, b + 0); // width（0 = 256）
    dir.writeUInt8(size >= 256 ? 0 : size, b + 1); // height
    dir.writeUInt8(0, b + 2); // palette
    dir.writeUInt8(0, b + 3); // reserved
    dir.writeUInt16LE(1, b + 4); // color planes
    dir.writeUInt16LE(32, b + 6); // bits per pixel
    dir.writeUInt32LE(data.length, b + 8); // image size
    dir.writeUInt32LE(offset, b + 12); // offset
    offset += data.length;
    body.push(data);
  });

  return Buffer.concat([header, dir, ...body]);
}

/** 写 iconset 目录并打成 .icns（需要 macOS 自带 iconutil）。 */
function writeIcns(workDir, outputFile, render) {
  const iconsetDir = path.join(workDir, "app.iconset");
  mkdirSync(iconsetDir, { recursive: true });
  for (const [fileName, size] of ICNS_ENTRIES) {
    writeFileSync(path.join(iconsetDir, fileName), render(size));
  }
  execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", outputFile], { stdio: "inherit" });
}

function main() {
  return (async () => {
    if (process.platform !== "darwin") {
      throw new Error("只能在 macOS 上跑（.icns 需要系统自带的 iconutil）。");
    }
    const { createCanvas, loadImage, GlobalFonts } = await loadCanvas();
    registerFonts(GlobalFonts);
    const source = await loadImage(SOURCE);
    const cardBox = findCardBox(createCanvas, source);
    const build = { createCanvas, source, cardBox };

    const mac = (badge) => ({
      insetRatio: MAC_INSET_RATIO,
      radiusRatio: MAC_RADIUS_RATIO,
      ...(badge ? { badge: { ...ENV_BADGES[badge] } } : {}),
    });
    const fullBleed = (badge) => ({
      insetRatio: FULL_BLEED_INSET_RATIO,
      radiusRatio: FULL_BLEED_RADIUS_RATIO,
      ...(badge ? { badge: { ...ENV_BADGES[badge] } } : {}),
    });
    const render = (shape) => (size) => renderIcon(build, size, shape);

    const workDir = mkdtempSync(path.join(ICONS_DIR, ".iconset-"));
    try {
      // ---- 正式版 ----
      writeFileSync(path.join(ICONS_DIR, "icon.png"), render(fullBleed())(256));
      writeIcns(workDir, path.join(ICONS_DIR, "icon.icns"), render(mac()));
      writeFileSync(
        path.join(ICONS_DIR, "icon.ico"),
        buildIco(ICO_SIZES.map((size) => ({ size, data: render(fullBleed())(size) }))),
      );

      // ---- UAT：三件套 + 紫色角标 ----
      const uatDir = path.join(ICONS_DIR, "uat");
      mkdirSync(uatDir, { recursive: true });
      writeFileSync(path.join(uatDir, "icon.png"), render(fullBleed("uat"))(256));
      writeIcns(path.join(workDir), path.join(uatDir, "icon.icns"), render(mac("uat")));
      writeFileSync(
        path.join(uatDir, "icon.ico"),
        buildIco(ICO_SIZES.map((size) => ({ size, data: render(fullBleed("uat"))(size) }))),
      );

      // ---- dev：Dock 覆盖（mac 网格）+ 窗口图标候选（全出血）+ 橙色角标 ----
      const devDir = path.join(ICONS_DIR, "dev");
      mkdirSync(devDir, { recursive: true });
      writeIcns(path.join(workDir), path.join(devDir, "icon-dev.icns"), render(mac("dev")));
      writeFileSync(path.join(devDir, "icon.png"), render(mac("dev"))(256));
      writeFileSync(path.join(devDir, "128x128@2x.png"), render(mac("dev"))(256));
      writeFileSync(path.join(devDir, "128x128.png"), render(mac("dev"))(128));
      writeFileSync(path.join(devDir, "32x32.png"), render(fullBleed("dev"))(32));

      // ---- 网页 / 浏览器图标（正式版，全出血）----
      writeFileSync(path.join(APP_PUBLIC_DIR, "mobilework-logo.png"), render(fullBleed())(256));
      writeFileSync(path.join(APP_PUBLIC_DIR, "favicon-32x32.png"), render(fullBleed())(32));
      writeFileSync(path.join(APP_PUBLIC_DIR, "favicon-16x16.png"), render(fullBleed())(16));
      writeFileSync(path.join(APP_PUBLIC_DIR, "apple-touch-icon.png"), render(fullBleed())(180));

      console.log(
        "[build-app-icons] 完成：\n"
        + `  源图       ${SOURCE}（卡片内容 ${cardBox.width}×${cardBox.height}）\n`
        + `  正式版     ${ICONS_DIR}/{icon.icns,icon.png,icon.ico}\n`
        + `  UAT        ${path.join(uatDir, "{icon.icns,icon.png,icon.ico}")}\n`
        + `  dev        ${path.join(devDir, "{icon-dev.icns,icon.png,128x128@2x.png,128x128.png,32x32.png}")}\n`
        + `  网页图标   ${APP_PUBLIC_DIR}/{mobilework-logo.png,favicon-32x32.png,favicon-16x16.png,apple-touch-icon.png}`,
      );
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  })();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
