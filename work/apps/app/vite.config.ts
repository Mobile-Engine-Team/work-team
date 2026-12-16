import os from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import { createFontScalePostcssPlugin } from "./src/app/lib/font-scale-css";

/**
 * 读 desktop 侧按 MOBILEWORK_ENV 选中的 env 文件（apps/desktop/.env.<env>，
 * 优先级见 scripts/desktop-env-file.cjs），构建期消费方与运行时拿同一份配置。
 */
function readDesktopEnvFile(): Record<string, string> {
  const { readDesktopEnv } = createRequire(import.meta.url)(
    "../desktop/scripts/desktop-env-file.cjs",
  ) as { readDesktopEnv: (env?: string) => Record<string, string> };
  return readDesktopEnv();
}

/**
 * dev server 的网关代理目标。不写死地址：和桌面端读同一份 env 文件
 * （apps/desktop/.env.<MOBILEWORK_ENV|uat>，见 scripts/desktop-env-file.cjs），
 * 所以缺省或 `MOBILEWORK_ENV=uat pnpm dev` 时 dev proxy 走 uat 网关。
 * `MOBILEWORK_ASSETS_PROXY_TARGET` 仍可显式覆盖；都没有则不注册 proxy —— 让
 * /asset 请求以 404 明确失败，而不是被悄悄转发到某个写死的环境。
 */
const devProxyTarget = ((): string => {
  const explicit = process.env.MOBILEWORK_ASSETS_PROXY_TARGET?.trim();
  if (explicit) return explicit;
  try {
    return readDesktopEnvFile().CMCC_BASE?.trim() ?? "";
  } catch {
    return "";
  }
})();

/** dev proxy 的网关 API 前缀：UAT `/mw2yunxi`，PROD 新网关 `/mw2yunxi`。 */
const devProxyPrefix = ((): string => {
  try {
    const raw = readDesktopEnvFile().MW_GATEWAY_PATH_PREFIX?.trim();
    if (raw) return raw.startsWith("/") ? raw.replace(/\/+$/, "") : `/${raw.replace(/\/+$/, "")}`;
  } catch {
    // 读不到 env 时退回老前缀
  }
  return "/mw2yunxi";
})();

const portValue = Number.parseInt(process.env.PORT ?? "", 10);
const devPort = Number.isFinite(portValue) && portValue > 0 ? portValue : 5173;
const allowedHosts = new Set<string>();
const envAllowedHosts = process.env.VITE_ALLOWED_HOSTS ?? "";

const addHost = (value?: string | null) => {
  const trimmed = value?.trim();
  if (!trimmed) return;
  allowedHosts.add(trimmed);
};

envAllowedHosts.split(",").forEach(addHost);
addHost(process.env.MOBILEWORK_PUBLIC_HOST ?? null);
const hostname = os.hostname();
addHost(hostname);
const shortHostname = hostname.split(".")[0];
if (shortHostname && shortHostname !== hostname) {
  addHost(shortHostname);
}
const appRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));
const appPackagePath = resolve(appRoot, "package.json");
const desktopPackagePath = resolve(appRoot, "..", "desktop", "package.json");

function readPackageVersion(packagePath: string): string | null {
  if (!existsSync(packagePath)) return null;

  const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as { version?: string };
  return parsed.version?.trim() || null;
}

const constantsPath = resolve(appRoot, "..", "..", "constants.json");

function readConstantsProductVersion(): string | null {
  if (!existsSync(constantsPath)) return null;
  const parsed = JSON.parse(readFileSync(constantsPath, "utf8")) as {
    productVersion?: string;
  };
  return parsed.productVersion?.trim() || null;
}

const buildAppVersion =
  process.env.VITE_MOBILEWORK_APP_VERSION?.trim() ||
  readPackageVersion(desktopPackagePath) ||
  readPackageVersion(appPackagePath) ||
  "0.0.0";

const { IN_APP_PRODUCT_NAME } = createRequire(import.meta.url)("../desktop/electron/app-identity.cjs");
process.env.VITE_MOBILEWORK_PRODUCT_NAME = IN_APP_PRODUCT_NAME;

const buildProductVersion =
  process.env.VITE_MOBILEWORK_PRODUCT_VERSION?.trim() ||
  readConstantsProductVersion() ||
  "MW-V1.0.1";

// Load the Tauri → Electron migration-release fragment if present. Written
// by scripts/migration/01-cut-migration-release.mjs for the specific
// release commit; absent otherwise so every other build has the migration
// prompt dormant. Pre-parsed here so Vite's define/import.meta.env picks
// up the keys without a custom plugin.
function loadMigrationReleaseEnv(): Record<string, string> {
  const fragmentPath = resolve(appRoot, ".env.migration-release");
  if (!existsSync(fragmentPath)) return {};
  const out: Record<string, string> = {};
  const raw = readFileSync(fragmentPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.search("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key.startsWith("VITE_")) continue;
    out[key] = trimmed.slice(eq + 1).trim();
  }
  return out;
}
const migrationReleaseEnv = loadMigrationReleaseEnv();

// Electron packaged builds load index.html via `file://`, so asset URLs
// must be relative. Tauri serves via its own protocol so absolute paths
// work there. Gate on an env var the electron build script sets.
const isElectronPackagedBuild = process.env.MOBILEWORK_ELECTRON_BUILD === "1";

/**
 * dev 态壳文档的 CSP（只报告、不拦截，安全整改 #60）。
 *
 * 打包态由壳协议响应头注入（apps/desktop/electron/security/shell-csp.mjs）；dev 态文档
 * 来自 Vite dev server，因此在这里用同一套语义的 dev 变体：Vite 会向 index.html 注入
 * react-refresh 的内联 preamble、HMR 走 ws，故 script-src 额外放行 'unsafe-inline'。
 * 目的是先把真实违反项观测出来，而不是立即改变行为。
 */
const DEV_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http: mobilework-case:",
  "media-src 'self' blob: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' http: https: ws: wss:",
  "frame-src 'self' blob: data: https: http: mobilework-case:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

export default defineConfig({
  base: isElectronPackagedBuild ? "./" : "/",
  define: {
    ...Object.fromEntries(
      Object.entries(migrationReleaseEnv).map(([k, v]) => [
        `import.meta.env.${k}`,
        JSON.stringify(v),
      ]),
    ),
    "import.meta.env.VITE_MOBILEWORK_PRODUCT_NAME": JSON.stringify(IN_APP_PRODUCT_NAME),
    "import.meta.env.VITE_MOBILEWORK_APP_VERSION": JSON.stringify(buildAppVersion),
    "import.meta.env.VITE_MOBILEWORK_PRODUCT_VERSION": JSON.stringify(buildProductVersion),
  },
  plugins: [
    {
      name: "openwork-dev-server-id",
      configureServer(server) {
        server.middlewares.use("/__openwork_dev_server_id", (_req, res) => {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ appRoot }));
        });
      },
    },
    tailwindcss(),
    react({
      babel: {
        plugins: [["babel-plugin-react-compiler", { compilationMode: "annotation" }]],
      },
    }),
  ],
  // 「设置 → 字体大小」只缩放字号：把字号/行高声明包成 calc(... * var(--mw-font-scale))，
  // 运行期只改变量，间距与布局不动。见 src/app/lib/font-scale-css.ts。
  css: {
    postcss: {
      plugins: [createFontScalePostcssPlugin()],
    },
  },
  server: {
    port: devPort,
    strictPort: true,
    headers: {
      "Content-Security-Policy-Report-Only": DEV_CSP_REPORT_ONLY,
    },
    ...(allowedHosts.size > 0 ? { allowedHosts: Array.from(allowedHosts) } : {}),
    fs: {
      allow: [appRoot, resolve(appRoot, "..", "desktop", "resources")],
    },
    // VITE_MOBILEWORK_ASSETS_API_BASE is a relative path like `/asset/api/v1/admin`；
    // dev 下由这里代理到网关。目标地址从 desktop 的 env 文件派生，见 devProxyTarget。
    ...(devProxyTarget
      ? {
          proxy: {
            "/mw2yunxi": {
              target: devProxyTarget,
              changeOrigin: true,
              rewrite: (path) => path.replace(/^\/mw2yunxi(?:\/api)?/, devProxyPrefix),
            },
            "/asset": { target: devProxyTarget, changeOrigin: true },
            "/mobilework-server": { target: devProxyTarget, changeOrigin: true },
          },
        }
      : {}),
  },
  build: {
    target: "esnext",
    // Desktop assets load locally; gzip size reporting adds unnecessary build memory pressure.
    reportCompressedSize: !isElectronPackagedBuild,
    rollupOptions: {
      input: {
        app: resolve(appRoot, "index.html"),
        browser: resolve(appRoot, "src", "react-app", "domains", "browser", "browser.html"),
        overlay: resolve(appRoot, "overlay.html"),
      },
    },
  },
  resolve: {
    alias: {
      "@": resolve(appRoot, "src"),
      "@composer-icons": resolve(appRoot, "..", "desktop", "resources", "icons"),
    },
  },
});
