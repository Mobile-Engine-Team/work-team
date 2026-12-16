import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { collectOsDisplayName, collectOsVersion } from "./os-info.mjs";

const MAC_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>ProductBuildVersion</key>
	<string>24G84</string>
	<key>ProductName</key>
	<string>macOS</string>
	<key>ProductVersion</key>
	<string>15.6.1</string>
</dict>
</plist>`;

describe("collectOsVersion", () => {
  it("darwin 读 SystemVersion.plist 的 ProductVersion（营销版本号）", async () => {
    const version = await collectOsVersion({
      platform: "darwin",
      readFileImpl: async () => MAC_PLIST,
      releaseImpl: () => "24.6.0",
    });
    assert.equal(version, "15.6.1");
  });

  it("darwin plist 不可读时回落 os.release()", async () => {
    const version = await collectOsVersion({
      platform: "darwin",
      readFileImpl: async () => {
        throw new Error("ENOENT");
      },
      releaseImpl: () => "24.6.0",
    });
    assert.equal(version, "24.6.0");
  });

  it("darwin plist 缺 ProductVersion 时回落 os.release()", async () => {
    const version = await collectOsVersion({
      platform: "darwin",
      readFileImpl: async () => "<dict></dict>",
      releaseImpl: () => "24.6.0",
    });
    assert.equal(version, "24.6.0");
  });

  it("win32/linux 直接取 os.release()", async () => {
    assert.equal(
      await collectOsVersion({ platform: "win32", readFileImpl: async () => "", releaseImpl: () => "10.0.22631" }),
      "10.0.22631",
    );
    assert.equal(
      await collectOsVersion({ platform: "linux", readFileImpl: async () => "", releaseImpl: () => "6.18.38" }),
      "6.18.38",
    );
  });

  it("release 为空时返回 null（不阻断检查流程）", async () => {
    assert.equal(
      await collectOsVersion({ platform: "linux", readFileImpl: async () => "", releaseImpl: () => "" }),
      null,
    );
  });
});

describe("collectOsDisplayName", () => {
  it("darwin：macOS + ProductVersion；plist 不可读只给 macOS", async () => {
    assert.equal(
      await collectOsDisplayName({ platform: "darwin", readFileImpl: async () => MAC_PLIST }),
      "macOS 15.6.1",
    );
    assert.equal(
      await collectOsDisplayName({
        platform: "darwin",
        readFileImpl: async () => {
          throw new Error("ENOENT");
        },
      }),
      "macOS",
    );
  });

  it("win32：os.version()（ProductName + 构建号）；取不到给 Windows", async () => {
    assert.equal(
      await collectOsDisplayName({ platform: "win32", versionImpl: () => "Windows 11 Pro 10.0.22631" }),
      "Windows 11 Pro 10.0.22631",
    );
    assert.equal(
      await collectOsDisplayName({
        platform: "win32",
        versionImpl: () => {
          throw new Error("unsupported");
        },
      }),
      "Windows",
    );
  });

  it("linux：/etc/os-release 的 PRETTY_NAME（识别 UOS/麒麟等发行版）", async () => {
    const osRelease = 'NAME="uos"\nVERSION="20"\nPRETTY_NAME="UOS Desktop 20 Professional"\n';
    assert.equal(
      await collectOsDisplayName({ platform: "linux", readFileImpl: async () => osRelease }),
      "UOS Desktop 20 Professional",
    );
  });

  it("linux：os-release 不可读/缺 PRETTY_NAME 时回落旧口径 type + release", async () => {
    const fallback = await collectOsDisplayName({
      platform: "linux",
      readFileImpl: async () => {
        throw new Error("ENOENT");
      },
      releaseImpl: () => "4.19.0-amd64-desktop",
      typeImpl: () => "Linux",
    });
    assert.equal(fallback, "Linux 4.19.0-amd64-desktop");
    const noPretty = await collectOsDisplayName({
      platform: "linux",
      readFileImpl: async () => 'NAME="uos"\n',
      releaseImpl: () => "4.19.0-amd64-desktop",
      typeImpl: () => "Linux",
    });
    assert.equal(noPretty, "Linux 4.19.0-amd64-desktop");
  });

  it("linux：release 也为空时返回 null", async () => {
    assert.equal(
      await collectOsDisplayName({
        platform: "linux",
        readFileImpl: async () => {
          throw new Error("ENOENT");
        },
        releaseImpl: () => "",
      }),
      null,
    );
  });
});
