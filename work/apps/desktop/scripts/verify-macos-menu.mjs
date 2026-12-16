// 在真实 Electron/macOS 中执行 main.mjs 的菜单装配；只替换与菜单语言无关的窗口动作。
// 不复制模板，不模拟 Menu 或系统语言 API。与 experiment/aex 的 CI 一样保留日志和截图。
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { app, BrowserWindow, Menu } from "electron";

const output = path.resolve(process.env.MENU_REPORT_DIR);
mkdirSync(output, { recursive: true });
app.setPath("userData", path.join(output, "user-data"));
const watchdog = setTimeout(() => { console.error("Menu probe timed out"); app.exit(2); }, 30_000);

// Electron 等待 ESM 入口加载结束才发 ready，不能在模块顶层 await whenReady。
async function verify() {
try {
  assert.equal(process.platform, "darwin", "This probe requires real macOS");
  await app.whenReady();
  const source = readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
  const start = source.indexOf("function installApplicationMenu() {");
  const end = source.indexOf("\nfunction applyApplicationMenuVisibility", start);
  assert.ok(start >= 0 && end > start, "Production menu entry must exist");
  const localizationUrl = new URL("../electron/application-menu-locale.mjs", import.meta.url);
  const localization = existsSync(localizationUrl) ? await import(localizationUrl.href) : {};
  const actions = [];
  const install = (disabled) => vm.runInNewContext(`${source.slice(start, end)}\ninstallApplicationMenu();`, {
    app, Menu, process, APP_NAME: "MobileWork", ...localization,
    isDevToolsDisabled: () => disabled,
    openSettingsFromNativeMenu: () => actions.push("settings"),
    toggleSidebarFromNativeMenu: () => actions.push("sidebar"),
  });
  const snapshot = (menu) => menu.items.map((item) => ({
    id: item.id, role: item.role, label: item.label, type: item.type,
    accelerator: item.accelerator, ...(item.submenu ? { submenu: snapshot(item.submenu) } : {}),
  }));
  const flatten = (menu) => menu.items.flatMap((item) => [item, ...(item.submenu ? flatten(item.submenu) : [])]);
  install(false);
  const menu = Menu.getApplicationMenu();
  const report = {
    electron: process.versions.electron,
    preferredSystemLanguages: app.getPreferredSystemLanguages(),
    applicationLocale: app.getLocale(), systemLocale: app.getSystemLocale(),
    menu: snapshot(menu),
  };
  writeFileSync(path.join(output, "menu.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  const window = new BrowserWindow({ width: 750, height: 420 });
  await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    `<h1>MobileWork native menu probe</h1><pre>${JSON.stringify(report.preferredSystemLanguages)}</pre>`,
  ));
  window.show();
  app.focus({ steal: true });
  // 截图保留顶部原生菜单；断言使用真实 Menu 对象，避免依赖辅助功能授权。
  execFileSync("/usr/sbin/screencapture", ["-x", path.join(output, "desktop.png")]);
  const expected = {
    "zh-Hans": ["文件", "编辑", "显示", "窗口", "设置…", "切换侧边栏", "拷贝"],
    "zh-Hant": ["檔案", "編輯", "顯示", "視窗", "設定…", "切換側邊欄", "拷貝"],
    "en-US": ["File", "Edit", "View", "Window", "Settings...", "Toggle Sidebar", "Copy"],
  }[process.env.MENU_LANGUAGE];
  assert.ok(expected, "A supported probe language is required");
  assert.ok(report.preferredSystemLanguages[0].startsWith(process.env.MENU_LANGUAGE), "OS language was configured");
  assert.deepEqual(menu.items.slice(1).map((item) => item.label), expected.slice(0, 4));
  const items = flatten(menu);
  for (const label of expected.slice(4)) assert.ok(items.some((item) => item.label === label), `Missing ${label}`);
  items.find((item) => item.label === expected[4]).click();
  items.find((item) => item.label === expected[5]).click();
  assert.deepEqual(actions, ["settings", "sidebar"]);
  assert.ok(items.some((item) => item.role === "toggledevtools"));
  assert.equal(items.find((item) => item.role === "copy").getDefaultRoleAccelerator(), "CommandOrControl+C");
  install(true);
  assert.ok(!flatten(Menu.getApplicationMenu()).some((item) => item.role === "toggledevtools"));
  console.log("PASS: native menu language, actions, shortcuts and DevTools policy");
  app.exit(0);
} catch (error) {
  console.error(error);
  app.exit(1);
} finally {
  clearTimeout(watchdog);
}
}
void verify();
