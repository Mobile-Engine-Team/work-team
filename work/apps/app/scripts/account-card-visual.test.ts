import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const accountPage = readFileSync(
  join(import.meta.dir, "../src/react-app/domains/settings/mobilework/pages/account.tsx"),
  "utf8",
);
const logoutDialog = readFileSync(
  join(
    import.meta.dir,
    "../src/react-app/domains/settings/mobilework/components/account-logout-dialog.tsx",
  ),
  "utf8",
);
const themeStyles = readFileSync(join(import.meta.dir, "../src/app/index.css"), "utf8");

describe("account card visual contract", () => {
  test("keeps the display name readable through the account card theme token", () => {
    const displayNameSpan = accountPage.match(
      /<span className="([^"]+)">\s*\{displayName\}\s*<\/span>/u,
    );

    expect(displayNameSpan).not.toBeNull();
    expect(displayNameSpan?.[1]).toContain("text-[var(--mw-account-card-text)]");
    expect(displayNameSpan?.[1]).not.toContain("text-[var(--mw-gray-1)]");
  });

  test("adapts account actions to dark mode", () => {
    expect(accountPage).toContain("dark:!text-[var(--mw-gray-1)]");
    expect(accountPage).toContain("dark:hover:!bg-[var(--mw-hover)]");
    expect(accountPage).toContain("dark:hover:!bg-[var(--mw-brand-light)]");
  });

  test("keeps account colors behind theme tokens", () => {
    const scopedComponents = `${accountPage}\n${logoutDialog}`;
    const darkTheme = themeStyles.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/u)?.[1];

    expect(scopedComponents).not.toMatch(/#[\dA-Fa-f]{3,8}|rgba?\(|\bbg-black(?:\/|\b)|\btext-white\b/u);
    expect(darkTheme).toContain("--mw-account-dialog-overlay:");
    expect(darkTheme).toContain("--mw-account-dialog-shadow:");
  });
});
