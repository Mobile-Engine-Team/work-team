import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(import.meta.dir, "./index.css"), "utf8");

describe("Windows caption is drawn by the page", () => {
  test("reserves a 32px page titlebar and does not use the Window Controls Overlay strip", () => {
    expect(css).toContain("--mw-window-caption-height: 32px");
    expect(css).toContain("padding-top: var(--mw-window-caption-height)");
    expect(css).not.toContain("titlebar-area-height");
    expect(css).not.toContain("#root::before");
  });

  test("mac defines the same 32px caption height so content clears the traffic-light band", () => {
    expect(css).toContain(
      "html.openwork-electron.openwork-platform-windows,\nhtml.openwork-electron.openwork-platform-mac {\n  --mw-window-caption-height: 32px;",
    );
    expect(css).toContain(
      "html.openwork-electron.openwork-platform-mac #root {\n  position: relative;\n  padding-top: var(--mw-window-caption-height);",
    );
  });

  test("shell fills #root content box instead of 100vh under Windows titlebar padding", () => {
    const shell = readFileSync(
      resolve(import.meta.dir, "../react-app/shell/app-shell-layout.tsx"),
      "utf8",
    );
    const sidebar = readFileSync(
      resolve(import.meta.dir, "../components/ui/sidebar.tsx"),
      "utf8",
    );
    const consoleShell = readFileSync(
      resolve(import.meta.dir, "../react-app/domains/console/console-shell.tsx"),
      "utf8",
    );
    expect(shell).toContain('"relative flex h-full w-full overflow-hidden"');
    expect(shell).not.toContain("h-screen w-screen");
    expect(sidebar).toContain("group/sidebar-wrapper flex h-full min-h-0 w-full");
    expect(sidebar).not.toContain("min-h-svh w-full has-data-[variant=inset]");
    expect(consoleShell).toContain("flex h-full w-full flex-col overflow-hidden");
    expect(consoleShell).not.toContain("h-screen w-screen");
  });

  test("the main window is frameless so native caption buttons are not painted over the page", () => {
    const main = readFileSync(
      resolve(import.meta.dir, "../../../desktop/electron/main.mjs"),
      "utf8",
    );
    expect(main).toContain("frame: false");
    expect(main).not.toContain("titleBarOverlay");
  });

  test("the employee drawer reaches the top of the window and can cover the caption buttons", () => {
    const drawer = readFileSync(
      resolve(import.meta.dir, "../react-app/domains/staff/employee4.0/employeeCreate/employee-create-drawer.tsx"),
      "utf8",
    );
    expect(drawer).toContain("fixed inset-y-0 right-0 z-50");
    expect(drawer).not.toContain("titlebar-area-height");
  });
});
