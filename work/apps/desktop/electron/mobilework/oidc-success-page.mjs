import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __oidcDir = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Asset resolution
// ---------------------------------------------------------------------------

// 九天智能 brand mark. Dev uses the source asset; packaged builds copy Vite's
// dist output (which includes public/) to <resources>/app-dist via extraResources.
const LOGO_CANDIDATES = [
  path.resolve(__oidcDir, "../../../app/public/jiutian-logo.svg"),
  path.resolve(__oidcDir, "../../../app/dist/jiutian-logo.svg"),
  ...(process.resourcesPath ? [path.join(process.resourcesPath, "app-dist", "jiutian-logo.svg")] : []),
];

// High-fidelity background and illustration live next to this module. They are
// bundled into the asar because electron-builder.yml includes "electron/**/*".
const BACKGROUND_CANDIDATES = [path.resolve(__oidcDir, "assets/oidc-bg.webp")];
const ILLUST_CANDIDATES = [path.resolve(__oidcDir, "assets/oidc-success-illust.png")];

const FALLBACK_LOGO = `<svg viewBox="0 0 200 92" xmlns="http://www.w3.org/2000/svg"><text x="0" y="58" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="32" font-weight="600" fill="#0F7DC1">九天智能</text></svg>`;

let cachedLogo = null;
let cachedBackgroundBase64 = null;
let cachedIllustBase64 = null;

function readFirstExisting(candidates, encoding) {
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, encoding);
    } catch {
      // try next candidate
    }
  }
  return null;
}

function readLogoSvg() {
  if (cachedLogo === null) {
    cachedLogo = readFirstExisting(LOGO_CANDIDATES, "utf8") || FALLBACK_LOGO;
  }
  return cachedLogo;
}

function readBackgroundBase64() {
  if (cachedBackgroundBase64 === null) {
    const buf = readFirstExisting(BACKGROUND_CANDIDATES);
    cachedBackgroundBase64 = buf ? buf.toString("base64") : "";
  }
  return cachedBackgroundBase64;
}

function readIllustrationBase64() {
  if (cachedIllustBase64 === null) {
    const buf = readFirstExisting(ILLUST_CANDIDATES);
    cachedIllustBase64 = buf ? buf.toString("base64") : "";
  }
  return cachedIllustBase64;
}

// ---------------------------------------------------------------------------
// Success page builder
// ---------------------------------------------------------------------------

export function buildOidcSuccessHtml() {
  const logoSvg = readLogoSvg();
  const bgBase64 = readBackgroundBase64();
  const illustBase64 = readIllustrationBase64();

  const bodyBackground = bgBase64
    ? `background: #FFFFFF url(data:image/webp;base64,${bgBase64}) center center / cover no-repeat fixed;`
    : "background: #FFFFFF;";

  const illustImg = illustBase64
    ? `<img class="success-illust" src="data:image/png;base64,${illustBase64}" alt="" />`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>登录成功 — MobileWork</title>
  <style>
    /* MobileWork design tokens mirrored for this standalone page. */
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; }
    body { font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif; ${bodyBackground} }

    /* 1920x1080 design canvas scaled to fit the browser window. */
    .stage {
      position: fixed;
      top: 50%;
      left: 50%;
      width: 1920px;
      height: 1080px;
      transform: translate(-50%, -50%) scale(var(--s, 1));
      transform-origin: center center;
      background: transparent;
      overflow: hidden;
    }

    /* Decorative blurred circles from the hi-fi design. */
    .blob {
      position: absolute;
      border-radius: 50%;
      filter: blur(200px);
      pointer-events: none;
      z-index: 1;
    }
    .blob-1 { left: 1378px; top: -196px; width: 648px; height: 662px; background: radial-gradient(circle at 50% 50%, rgba(188,234,253,0.85) 0%, rgba(204,240,255,0) 70%); }
    .blob-2 { left: 905px; top: -173px; width: 575px; height: 433px; background: radial-gradient(circle at 50% 50%, rgba(203,255,252,0.85) 0%, rgba(208,255,253,0) 70%); }
    .blob-3 { left: 1345px; top: 655px; width: 681px; height: 689px; background: radial-gradient(circle at 50% 50%, rgba(227,234,255,0.85) 0%, rgba(237,217,255,0) 70%); }

    /* Brand logo (top-left per design) — fixed to viewport so it stays at 40,40 regardless of stage scaling. */
    .logo { position: fixed; left: 40px; top: 40px; width: 200px; height: 92px; z-index: 2; }
    .logo svg { width: 100%; height: 100%; }

    /* Success card. */
    .card {
      position: absolute;
      left: 1286px;
      top: 355px;
      width: 400px;
      height: 300px;
      background: linear-gradient(182deg, #CFFFF2 2%, rgba(255,255,255,0.7) 50%);
      border: 2px solid #FFFFFF;
      border-radius: 20px;
      box-shadow: 0px 4px 62px 0px rgba(183,214,245,0.42);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      z-index: 3;
      animation: cardEnter 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    @keyframes cardEnter { from { opacity: 0; transform: translateY(12px) scale(0.96); } to { opacity: 1; transform: translateY(0) scale(1); } }

    .card-content {
      position: absolute;
      inset: 0;
    }

    /* Matches the hi-fi "容器 119064" — icon + title + subtitle, centered, 16px gap. */
    .success-main {
      position: absolute;
      left: 40px;
      top: 24px;
      width: 321px;
      height: 160px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
    }

    .success-illust { width: 90px; height: 78px; object-fit: contain; display: block; }

    .card-title { font-size: 28px; font-weight: 400; line-height: 28px; color: #121314; letter-spacing: auto; }
    .card-subtitle { font-size: 14px; font-weight: 400; line-height: 22px; color: #7C8085; letter-spacing: auto; text-align: center; white-space: nowrap; }

    /* Matches the hi-fi bottom hint text at (80, 254). */
    .success-hint {
      position: absolute;
      left: 80px;
      top: 254px;
      width: 224px;
      font-size: 14px;
      font-weight: 400;
      line-height: 22px;
      color: #7C8085;
      letter-spacing: auto;
      text-align: center;
      white-space: nowrap;
    }

    @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
  </style>
</head>
<body>
  <div class="logo">${logoSvg}</div>
  <div class="stage" id="stage">
    <div class="blob blob-1"></div>
    <div class="blob blob-2"></div>
    <div class="blob blob-3"></div>
    <div class="card">
      <div class="card-content">
        <div class="success-main">
          ${illustImg}
          <div class="card-title">登录成功</div>
          <div class="card-subtitle">智能办公迁移与AI编码，一人指挥蜂群专家协同执行</div>
        </div>
        <div class="success-hint">欢迎回来，返回桌面客户端继续使用</div>
      </div>
    </div>
  </div>
  <script>
    function fit() {
      var sx = window.innerWidth / 1920;
      var sy = window.innerHeight / 1080;
      document.getElementById('stage').style.setProperty('--s', Math.min(sx, sy, 1));
    }
    fit();
    window.addEventListener('resize', fit);
  </script>
</body>
</html>`;
}
