import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { localizeApplicationMenu, resolveMenuLanguage } from "./application-menu-locale.mjs";

test("系统首选语言按顺序匹配，中文脚本优先于地区", () => {
  for (const language of ["zh", "zh-CN", "zh_SG", "zh-Hans-US", "zh-Hans-TW"]) {
    assert.equal(resolveMenuLanguage([language]), "zh-Hans", language);
  }
  for (const language of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant-CN"]) {
    assert.equal(resolveMenuLanguage([language]), "zh-Hant", language);
  }
  assert.equal(resolveMenuLanguage(["en-GB", "zh-CN"]), "en");
  assert.equal(resolveMenuLanguage(["fr-FR", "zh-CN", "en-US"]), "zh-Hans");
  assert.equal(resolveMenuLanguage(["fr-FR", "en-US", "zh-CN"]), "en");
  assert.equal(resolveMenuLanguage([]), "en");
  assert.equal(resolveMenuLanguage(["invalid_locale_!", "ja-JP"]), "en");
});

// 执行生产入口，保证所有真实子菜单都有翻译，且非 macOS 不受影响。
const source = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
const start = source.indexOf("function installApplicationMenu() {");
const end = source.indexOf("\nfunction applyApplicationMenuVisibility", start);
assert.ok(start >= 0 && end > start);
function build(platform, language, disabled = false) {
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  let template = [];
  const actions = [];
  vm.runInNewContext(`${source.slice(start, end)}\ninstallApplicationMenu();`, {
    process: { platform }, APP_NAME: "MobileWork UAT", localizeApplicationMenu,
    app: { getPreferredSystemLanguages: () => {
      assert.equal(platform, "darwin");
      return [language];
    } },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu: (items) => { template = items; } },
    isDevToolsDisabled: () => disabled,
    openSettingsFromNativeMenu: () => actions.push("settings"),
    toggleSidebarFromNativeMenu: () => actions.push("sidebar"),
  });
  return { template, actions };
}
const flatten = (items) => items.flatMap((item) => [item, ...flatten(item.submenu ?? [])]);

for (const language of ["zh-Hans", "zh-Hant"]) {
  test(`${language} 覆盖生产菜单全部文案并保留动作、快捷键、品牌和开发工具策略`, () => {
    const { template, actions } = build("darwin", language);
    const english = flatten(build("darwin", "en-US").template);
    const translated = flatten(template);
    assert.equal(translated.length, english.length);
    translated.forEach((item, index) => {
      const original = english[index];
      assert.equal(item.role, original.role);
      assert.equal(item.accelerator, original.accelerator);
      assert.equal(typeof item.click, typeof original.click);
      if (item.type !== "separator" && index !== 0) {
        assert.match(item.label, /[\u3400-\u9fff]/, item.id ?? item.role);
      }
    });
    assert.equal(template[0].label, "MobileWork UAT");
    for (const role of ["about", "hide", "quit"]) {
      assert.ok(translated.find((item) => item.role === role).label.endsWith("MobileWork UAT"));
    }
    translated.find((item) => item.id === "settings").click();
    translated.find((item) => item.id === "sidebar").click();
    assert.deepEqual(actions, ["settings", "sidebar"]);
    assert.ok(translated.some((item) => item.role === "toggleDevTools"));
    assert.ok(!flatten(build("darwin", language, true).template).some((item) => item.role === "toggleDevTools"));
  });
}

test("英文回退不改写原模板；不修改调用方数据", () => {
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const template = [{ id: "file", label: "File", submenu: [{ role: "copy" }] }];
  const before = structuredClone(template);
  assert.equal(localizeApplicationMenu(template, ["en-US"], "MobileWork"), template);
  assert.equal(localizeApplicationMenu(template, ["ja-JP"], "MobileWork"), template);
  const submenu = localizeApplicationMenu(template, ["zh-CN"], "MobileWork")[0].submenu;
  assert.ok(Array.isArray(submenu));
  assert.equal(submenu[0].label, "拷贝");
  assert.deepEqual(template, before);
});

for (const platform of ["win32", "linux"]) {
  test(`${platform} 保持既有菜单且不读取 macOS 语言`, () => {
    const { template } = build(platform, "zh-CN");
    assert.deepEqual(Array.from(template, (item) => item.label), ["File", "Edit", "View", "Window"]);
    assert.ok(!flatten(template).some((item) => item.id === "settings"));
  });
}
