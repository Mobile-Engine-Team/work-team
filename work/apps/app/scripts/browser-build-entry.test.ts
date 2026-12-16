import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP_ROOT = join(import.meta.dir, "..");
const viteConfig = readFileSync(join(APP_ROOT, "vite.config.ts"), "utf8");
const buildScript = readFileSync(join(APP_ROOT, "scripts", "build.mjs"), "utf8");
// browser.html 的地址由 WindowManager.getBrowserUrl 生成；WindowManager 已从
// browser/app.mjs 抽到独立文件，断言必须跟着实现走，否则测试读的是空壳。
const desktopWindowManager = readFileSync(
  join(APP_ROOT, "..", "desktop", "electron", "browser", "window-manager.mjs"),
  "utf8",
);

describe("inner browser build entry", () => {
  test("Vite includes browser.html in the shared prod and UAT multi-page build", () => {
    expect(viteConfig).toContain(
      'browser: resolve(appRoot, "src", "react-app", "domains", "browser", "browser.html")',
    );
  });

  test("the shared build command rejects prod or UAT output without browser.html", () => {
    expect(buildScript).toContain('raw !== "prod" && raw !== "uat"');
    expect(buildScript).toContain('[viteBin, "build", "--mode", mode]');
    expect(buildScript).toMatch(/"browser",\s*"browser\.html"/);
    expect(buildScript).toContain("Browser document missing from ${mode} output");
  });

  test("Electron loads the same nested browser document emitted by Vite", () => {
    expect(desktopWindowManager).toContain(
      "'app-dist', 'src/react-app/domains/browser/browser.html'",
    );
    expect(desktopWindowManager).toContain(
      "'../../../app/dist/src/react-app/domains/browser/browser.html'",
    );
  });
});
