import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import ts from "typescript";

import { currentLocale, setLocale } from "../src/i18n";
import en from "../src/i18n/locales/en";
import zh from "../src/i18n/locales/zh";

const SETTINGS_ROOT = join(import.meta.dir, "../src/react-app/domains/settings/mobilework");
const LOCALIZED_UI_FILES = new Set([
  "components/account-avatar-dialog.tsx",
  "components/account-avatar-editor.tsx",
  "components/account-logout-dialog.tsx",
  "components/avatar-crop-viewport.tsx",
  "components/changelog-dialog.tsx",
  "components/diagnostics-dialog.tsx",
  "components/memory-manage-dialog.tsx",
  "components/mw-confirm-dialog.tsx",
  "components/shortcuts-dialog.tsx",
  "content/model-providers.ts",
  "mw-settings-route.tsx",
  "pages/account.tsx",
  "pages/connected-apps.tsx",
  "pages/help.tsx",
  "pages/memory.tsx",
  "pages/models.tsx",
  "pages/personalization.tsx",
  "pages/security.tsx",
  "pages/software.tsx",
  "pages/system.tsx",
  "sandbox/audit-log-page.tsx",
  "sandbox/audit-log.ts",
  "sandbox/file-security-page.tsx",
  "sandbox/rules.ts",
  "sandbox/sandbox-security-card.tsx",
  "sandbox/sub-page-header.tsx",
  "sandbox/use-sandbox-settings.ts",
  "sections.ts",
  "venusguard/audit-kit.tsx",
  "venusguard/behavior-audit-dialog.tsx",
  "venusguard/client.ts",
  "venusguard/detail-dialog.tsx",
  "venusguard/display.ts",
  "venusguard/session-audit-dialog.tsx",
]);

function settingsSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return settingsSourceFiles(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });
}

function executableChineseStrings(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const failures: string[] = [];

  function inspect(node: ts.Node) {
    const text = ts.isJsxText(node)
      ? node.getText(sourceFile).trim()
      : ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)
        ? node.text
        : "";

    if (/[\u3400-\u9fff]/u.test(text)) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      failures.push(`${relative(SETTINGS_ROOT, file)}:${line + 1} ${JSON.stringify(text)}`);
    }
    ts.forEachChild(node, inspect);
  }

  inspect(sourceFile);
  return failures;
}

function localizedRelativePath(file: string): string {
  return relative(SETTINGS_ROOT, file).replaceAll("\\", "/");
}

function referencedTranslationKeys(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const keys = new Set<string>();

  function inspect(node: ts.Node) {
    if (ts.isStringLiteralLike(node) && node.text.startsWith("mw_settings.")) {
      keys.add(node.text);
    }
    ts.forEachChild(node, inspect);
  }

  inspect(sourceFile);
  return [...keys];
}

describe("MobileWork settings localization", () => {
  test("localizes the my-usage action", () => {
    expect(en["mw_settings.account.my_usage"]).toBe("My points");
    expect(zh["mw_settings.account.my_usage"]).toBe("我的积分");
  });

  test("keeps the blacklist disposition suffix compact for the select trigger", () => {
    // 高保 74:025587 用半角括号；全角括号会让「其他(剪切、复制等)」在第四列被截断。
    expect(zh["mw_settings.security.sandbox.disposition.other_suffix"]).toBe("(剪切、复制等)");
  });

  test("localizes the usage-balance account-menu action", () => {
    expect(en["mw_settings.account.usage_balance"]).toBe("Usage balance");
    expect(zh["mw_settings.account.usage_balance"]).toBe("用量余额");
    expect(en["mw_settings.account.usage_points_unit"]).toBe("points");
    expect(zh["mw_settings.account.usage_points_unit"]).toBe("积分");
    expect(en["mw_settings.account.usage_balance_refresh"]).toBe("Refresh usage balance");
    expect(zh["mw_settings.account.usage_balance_refresh"]).toBe("刷新用量余额");
    expect(en["mw_settings.account.token_quota_exceeded"]).toBe(
      "Current points quota has reached the limit.",
    );
    expect(zh["mw_settings.account.token_quota_exceeded"]).toBe("当前积分配额已达上限");
    expect(zh["mw_settings.account.raise_quota"]).toBe("提升额度");
    expect(en["mw_settings.account.raise_quota"]).toBe("Increase quota");
  });

  test("localizes external-link failure feedback", () => {
    expect(en["mw_settings.common.open_link_failed"]).toBe("Could not open the link");
    expect(zh["mw_settings.common.open_link_failed"]).toBe("无法打开链接");
  });

  test("localizes help-page feedback row", () => {
    expect(en["mw_settings.help.feedback"]).toBe("Feedback");
    expect(zh["mw_settings.help.feedback"]).toBe("意见反馈");
    expect(en["mw_settings.help.feedback_submit"]).toBe("Submit");
    expect(zh["mw_settings.help.feedback_submit"]).toBe("提交");
  });

  test("localizes logout failure feedback", () => {
    expect(en["mw_settings.account.logout_failed"]).toBe("Failed to sign out. Please try again.");
    expect(zh["mw_settings.account.logout_failed"]).toBe("退出登录失败，请重试。");
  });

  test("notifies mounted settings UI when the locale changes", () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const events: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        dispatchEvent(event: Event) {
          events.push(event.type);
          return true;
        },
        localStorage: { setItem() {} },
      },
    });

    const previousLocale = currentLocale();
    try {
      setLocale("en");
      expect(events).toContain("openwork:locale-change");
    } finally {
      // localeValue 是模块级状态:不还原会把 "en" 泄漏给随后加载的测试文件
      // (maf-refusal-adapter 的 zh 拒答文案断言即受害者)。
      setLocale(previousLocale);
      if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("contains no hard-coded Chinese UI copy", () => {
    const failures = settingsSourceFiles(SETTINGS_ROOT)
      .filter((file) => LOCALIZED_UI_FILES.has(localizedRelativePath(file)))
      .flatMap(executableChineseStrings);

    expect(failures).toEqual([]);
  });

  test("defines every MobileWork settings key in English and Chinese", () => {
    const referencedKeys = settingsSourceFiles(SETTINGS_ROOT)
      .filter((file) => LOCALIZED_UI_FILES.has(localizedRelativePath(file)))
      .flatMap(referencedTranslationKeys);
    const enKeys = Object.keys(en).filter((key) => key.startsWith("mw_settings."));
    const zhKeys = Object.keys(zh).filter((key) => key.startsWith("mw_settings."));

    expect(zhKeys.sort()).toEqual(enKeys.sort());
    expect(referencedKeys.filter((key) => !(key in en)).sort()).toEqual([]);
    expect(referencedKeys.filter((key) => !(key in zh)).sort()).toEqual([]);
  });
});
