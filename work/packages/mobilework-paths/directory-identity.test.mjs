import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  decodeOpencodeDirectoryHeader,
  directoryComparisonIsCaseSensitive,
  directoryComparisonKey,
  directoryWithin,
  encodeOpencodeDirectoryHeader,
  findLongestOwningIndex,
  findLongestOwningRoot,
  normalizedDirectoryPath,
  onDiskDirectorySpellingBestEffort,
  stripTrailingSeparator,
  stripWindowsVerbatimPrefix,
} from "./directory-identity.mjs";

describe("encodeOpencodeDirectoryHeader / decodeOpencodeDirectoryHeader", () => {
  it("ASCII 路径原样传输（与 SDK / 既有代理口径一致）", () => {
    assert.equal(encodeOpencodeDirectoryHeader("/home/Admin/MobileWork"), "/home/Admin/MobileWork");
    assert.equal(encodeOpencodeDirectoryHeader("  /ws/a  "), "/ws/a");
    assert.equal(encodeOpencodeDirectoryHeader(""), "");
    assert.equal(encodeOpencodeDirectoryHeader(null), "");
  });

  it("非 ASCII 路径走百分号编码：头值必须是纯 ASCII（否则 fetch 构造 Headers 抛错）", () => {
    // 回归（2026-09-28 现场）：`/media/Admin/数据盘1/2、mobilework/zidonghua` 原样进
    // `x-opencode-directory` ⇒ TypeError: Cannot convert argument to a ByteString。
    const directory = "/media/Admin/数据盘1/2、mobilework/zidonghua";
    const header = encodeOpencodeDirectoryHeader(directory);
    assert.equal(header, encodeURIComponent(directory));
    assert.match(header, /^[\x20-\x7e]+$/);
    assert.equal(decodeOpencodeDirectoryHeader(header), directory);
    // 头值可直接构造 Headers（原样那种写法会在这里抛）
    assert.equal(new Headers({ "x-opencode-directory": header }).get("x-opencode-directory"), header);
  });

  it("反斜杠统一成正斜杠（header 传输会剥掉反斜杠，引擎的 absolute() 会判非绝对路径）", () => {
    assert.equal(encodeOpencodeDirectoryHeader("C:\\Users\\测试\\ws"), encodeURIComponent("C:/Users/测试/ws"));
    assert.equal(encodeOpencodeDirectoryHeader("C:\\ws"), "C:/ws");
  });

  it("解码两种形态：编码过的还原，裸路径原样（含字面量 % 也不误伤）", () => {
    assert.equal(decodeOpencodeDirectoryHeader(encodeURIComponent("/ws/中文 目录")), "/ws/中文 目录");
    assert.equal(decodeOpencodeDirectoryHeader("/ws/中文 目录"), "/ws/中文 目录");
    // 目录名里真有 `%` 但没构成转义序列：不得尝试解码
    assert.equal(decodeOpencodeDirectoryHeader("/ws/100%"), "/ws/100%");
    assert.equal(decodeOpencodeDirectoryHeader("/ws/100%2"), "/ws/100%2");
    assert.equal(decodeOpencodeDirectoryHeader(""), "");
    assert.equal(decodeOpencodeDirectoryHeader(null), "");
  });

  it("半截转义序列不抛错（旧实现 decodeURIComponent 会打断整个代理）", () => {
    assert.equal(decodeOpencodeDirectoryHeader("/ws/bad%zz"), "/ws/bad%zz");
    assert.equal(decodeOpencodeDirectoryHeader("/ws/%E4%B8"), "/ws/%E4%B8");
  });

  it("落单代理项不会让编码抛错（非 UTF-8 文件名在 Node 里是这种字符串）", () => {
    const lone = "/ws/\uD800x";
    const header = encodeOpencodeDirectoryHeader(lone);
    assert.equal(header, encodeURIComponent("/ws/\uFFFDx"));
    assert.match(header, /^[\x20-\x7e]+$/);
  });
});

describe("directoryComparisonIsCaseSensitive", () => {
  it("darwin/win32 不区分大小写，linux 与未知平台区分", () => {
    assert.equal(directoryComparisonIsCaseSensitive("darwin"), false);
    assert.equal(directoryComparisonIsCaseSensitive("win32"), false);
    assert.equal(directoryComparisonIsCaseSensitive("linux"), true);
    // 未知平台（含浏览器下 process 缺失）按保守口径：区分大小写，绝不把两个目录合并
    assert.equal(directoryComparisonIsCaseSensitive(""), true);
  });
});

describe("stripWindowsVerbatimPrefix", () => {
  it("盘符形式剥掉前缀（两种写法）", () => {
    assert.equal(stripWindowsVerbatimPrefix("\\\\?\\C:\\ws"), "C:\\ws");
    assert.equal(stripWindowsVerbatimPrefix("//?/C:/ws"), "C:/ws");
  });

  it("UNC 形式归一回 \\\\server\\share（不能退化成 \\\\\\server）", () => {
    assert.equal(stripWindowsVerbatimPrefix("\\\\?\\UNC\\srv\\share\\dir"), "\\\\srv\\share\\dir");
    assert.equal(stripWindowsVerbatimPrefix("\\\\?\\UNC\\srv\\share"), "\\\\srv\\share");
  });

  it("普通路径与裸前缀原样/剥空", () => {
    assert.equal(stripWindowsVerbatimPrefix("/Users/x/ws"), "/Users/x/ws");
    assert.equal(stripWindowsVerbatimPrefix("\\\\?\\"), "");
  });
});

describe("onDiskDirectorySpellingBestEffort", () => {
  // 假文件系统：只认这些目录条目（含大小写与磁盘不同的情形）。
  const tree = {
    "/": ["Users"],
    "/Users": ["noah"],
    "/Users/noah": ["MobileWork"],
    "/Users/noah/MobileWork": ["mw-4"],
    "/Users/noah/MobileWork/mw-4": [],
  };
  const readdir = (directory) => {
    if (!(directory in tree)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return tree[directory];
  };

  it("逐层重拼成磁盘真实大小写", () => {
    assert.equal(
      onDiskDirectorySpellingBestEffort("/users/noah/mobilework/mw-4/", readdir),
      "/Users/noah/MobileWork/mw-4",
    );
    assert.equal(onDiskDirectorySpellingBestEffort("/USERS/NOAH/MOBILEWORK", readdir), "/Users/noah/MobileWork");
  });

  it("已经是磁盘拼写时原样返回", () => {
    assert.equal(onDiskDirectorySpellingBestEffort("/Users/noah/MobileWork", readdir), "/Users/noah/MobileWork");
  });

  it("任一层读不到 / 不存在就整条保持原拼写（不做部分改写）", () => {
    assert.equal(onDiskDirectorySpellingBestEffort("/users/noah/ghost/mw-4", readdir), "/users/noah/ghost/mw-4");
    assert.equal(onDiskDirectorySpellingBestEffort("/users/noah/mobilework/new-dir", readdir), "/users/noah/mobilework/new-dir");
    assert.equal(onDiskDirectorySpellingBestEffort("/etc/passwd", readdir), "/etc/passwd");
  });

  it("非 POSIX 绝对路径与缺 readdir 时原样返回（Windows 由键折叠覆盖）", () => {
    assert.equal(onDiskDirectorySpellingBestEffort("C:\\ws\\root", readdir), "C:\\ws\\root");
    assert.equal(onDiskDirectorySpellingBestEffort("relative/dir", readdir), "relative/dir");
    assert.equal(onDiskDirectorySpellingBestEffort("/users/noah", undefined), "/users/noah");
    assert.equal(onDiskDirectorySpellingBestEffort("", readdir), "");
  });
});

describe("spelling 注入（Linux 这类大小写敏感平台靠它对上，而不是折叠大小写）", () => {
  // 真实实现是逐层 readdir 重拼（任意深度都认）；stub 用等价的前缀替换。
  const spelling = (path) => path.replace("/users/noah/mobilework", "/Users/noah/MobileWork");

  it("身份键：注入 spelling 后，登记表的小写拼写 == 引擎上报的磁盘拼写（linux 也相等）", () => {
    const registered = directoryComparisonKey("/users/noah/mobilework/mw-4", { platform: "linux", spelling });
    const fromEngine = directoryComparisonKey("/Users/noah/MobileWork/mw-4", { platform: "linux", spelling });
    assert.equal(registered, fromEngine);
    // 不注入 spelling 时 linux 上仍不相等——这正是片 32 要解决的问题
    assert.notEqual(
      directoryComparisonKey("/users/noah/mobilework/mw-4", { platform: "linux" }),
      directoryComparisonKey("/Users/noah/MobileWork/mw-4", { platform: "linux" }),
    );
  });

  it("包含判定与最长归属同样认 spelling", () => {
    assert.equal(
      directoryWithin("/users/noah/mobilework/mw-4/s1", "/Users/noah/MobileWork/mw-4", "/", {
        platform: "linux",
        spelling,
      }),
      true,
    );
    assert.equal(
      findLongestOwningRoot("/users/noah/mobilework/mw-4/s1", ["/users/noah/mobilework", "/Users/noah/MobileWork/mw-4"], "/", {
        platform: "linux",
        spelling,
      }),
      "/Users/noah/MobileWork/mw-4",
    );
  });
});

describe("normalizedDirectoryPath", () => {
  it("剥尾分隔符；空输入返回空、根路径保留", () => {
    assert.equal(normalizedDirectoryPath("/ws/root/"), "/ws/root");
    assert.equal(normalizedDirectoryPath("/ws/root///"), "/ws/root");
    assert.equal(normalizedDirectoryPath(""), "");
    assert.equal(normalizedDirectoryPath("   "), "");
    assert.equal(normalizedDirectoryPath("/"), "/");
    assert.equal(normalizedDirectoryPath("//"), "/");
  });

  it("platform 口径只在 win32 统一分隔符（POSIX 的反斜杠是合法文件名字符）", () => {
    assert.equal(normalizedDirectoryPath("C:\\ws\\root\\", { platform: "linux" }), "C:\\ws\\root\\");
    assert.equal(normalizedDirectoryPath("C:\\ws\\root\\", { platform: "win32" }), "C:/ws/root");
  });

  it("forward 口径任何平台都统一成 `/`（渲染层/router 的传输拼写）", () => {
    assert.equal(normalizedDirectoryPath("C:\\ws\\root\\", { separators: "forward" }), "C:/ws/root");
    assert.equal(
      normalizedDirectoryPath("\\\\?\\UNC\\srv\\share\\dir", { separators: "forward" }),
      "//srv/share/dir",
    );
  });

  it("不折叠大小写（传输拼写必须保真）", () => {
    assert.equal(normalizedDirectoryPath("/Users/Noah/ws", { platform: "darwin" }), "/Users/Noah/ws");
  });
});

describe("directoryComparisonKey", () => {
  it("darwin/win32 折叠大小写，linux 保留", () => {
    assert.equal(directoryComparisonKey("/Users/Noah/MobileWork", { platform: "darwin" }), "/users/noah/mobilework");
    assert.equal(directoryComparisonKey("\\\\?\\C:\\WS\\Root", { platform: "win32" }), "c:/ws/root");
    assert.equal(directoryComparisonKey("/Users/Noah/MobileWork", { platform: "linux" }), "/Users/Noah/MobileWork");
  });

  it("caseSensitive 显式覆盖优先于平台口径（渲染层用它传 navigator 判定结果）", () => {
    assert.equal(directoryComparisonKey("/Users/Noah", { platform: "darwin", caseSensitive: true }), "/Users/Noah");
    assert.equal(
      directoryComparisonKey("/Users/Noah", { platform: "linux", caseSensitive: false, separators: "forward" }),
      "/users/noah",
    );
  });

  it("同一目录的不同拼写得到同一个键（大小写 + 尾分隔符 + 扩展前缀）", () => {
    const a = directoryComparisonKey("/users/noah/mobilework/mw-4", { platform: "darwin" });
    const b = directoryComparisonKey("/Users/Noah/MobileWork/mw-4/", { platform: "darwin" });
    assert.equal(a, b);
    const verbatim = directoryComparisonKey("\\\\?\\C:\\ws", { platform: "win32" });
    const plain = directoryComparisonKey("C:\\ws\\", { platform: "win32" });
    assert.equal(verbatim, plain);
  });
});

describe("stripTrailingSeparator", () => {
  it("按给定 sep 循环剥（win32 的 sep 是反斜杠）", () => {
    assert.equal(stripTrailingSeparator("/ws/root///", "/"), "/ws/root");
    assert.equal(stripTrailingSeparator("C:\\ws\\\\", "\\"), "C:\\ws");
    assert.equal(stripTrailingSeparator("C:\\ws/", "/"), "C:\\ws");
    assert.equal(stripTrailingSeparator("/", "/"), "");
  });
});

describe("directoryWithin", () => {
  it("根本身与子树命中；共享字符串前缀的兄弟目录不命中", () => {
    assert.equal(directoryWithin("/ws/root", "/ws/root", "/"), true);
    assert.equal(directoryWithin("/ws/root/sub/s1", "/ws/root", "/"), true);
    assert.equal(directoryWithin("/ws/root-other", "/ws/root", "/"), false);
    assert.equal(directoryWithin("", "/ws/root", "/"), false);
    assert.equal(directoryWithin("/ws/root", "", "/"), false);
  });

  it("两侧都剥尾分隔符；`sep` 由调用方给", () => {
    assert.equal(directoryWithin("/ws/root/", "/ws/root", "/"), true);
    assert.equal(directoryWithin("/ws/root/sub/", "/ws/root//", "/"), true);
  });

  it("大小写口径缺省跟随平台，可显式覆盖", () => {
    assert.equal(directoryWithin("/WS/ROOT/sub", "/ws/root", "/", { platform: "darwin" }), true);
    assert.equal(directoryWithin("/WS/ROOT/sub", "/ws/root", "/", { platform: "linux" }), false);
    assert.equal(
      directoryWithin("/WS/ROOT/sub", "/ws/root", "/", { platform: "linux", caseSensitive: false }),
      true,
    );
  });

  it("realpath 注入对两侧生效（符号链接/别名不会只归一一边）", () => {
    const realpath = (path) => (path.startsWith("/var/") ? `/private${path}` : path);
    assert.equal(directoryWithin("/var/ws/sub", "/private/var/ws", "/", { realpath }), true);
  });

  it("扩展前缀在包含判定里也归一（此前只有身份键归一）", () => {
    assert.equal(directoryWithin("\\\\?\\C:\\ws\\sub", "C:\\ws", "\\", { platform: "win32" }), true);
  });

  it("未命中时以原始 directory 回调 onMismatch（不改变返回值）", () => {
    const seen = [];
    const mismatch = (directory) => seen.push(directory);
    assert.equal(directoryWithin("/other/x", "/ws/root", "/", { onMismatch: mismatch }), false);
    assert.deepEqual(seen, ["/other/x"]);
    assert.equal(directoryWithin("/ws/root/x", "/ws/root", "/", { onMismatch: mismatch }), true);
    assert.deepEqual(seen, ["/other/x"]);
  });

  it("POSIX 根、Windows 盘根和 UNC 根不会被剥空或拼成双分隔符", () => {
    assert.equal(directoryWithin("/", "/", "/"), true);
    assert.equal(directoryWithin("/any/child", "/", "/"), true);
    assert.equal(directoryWithin("relative", "/", "/"), false);
    assert.equal(directoryWithin("C:\\", "C:\\", "\\", { platform: "win32" }), true);
    assert.equal(directoryWithin("C:\\work\\a", "C:\\", "\\", { platform: "win32" }), true);
    assert.equal(directoryWithin("D:\\work", "C:\\", "\\", { platform: "win32" }), false);
    assert.equal(
      directoryWithin("\\\\server\\share\\work", "\\\\server\\share\\", "\\", { platform: "win32" }),
      true,
    );
    assert.equal(
      directoryWithin("\\\\server\\other\\work", "\\\\server\\share\\", "\\", { platform: "win32" }),
      false,
    );
  });
});

describe("findLongestOwningIndex / findLongestOwningRoot", () => {
  const roots = ["/ws/root", "/ws/root/sub", "/ws/root-other", ""];

  it("取最具体的包含者；空串根不参与；无命中返回 -1 / null", () => {
    assert.equal(findLongestOwningIndex("/ws/root/sub/s1", roots, "/"), 1);
    assert.equal(findLongestOwningRoot("/ws/root/sub/s1", roots, "/"), "/ws/root/sub");
    assert.equal(findLongestOwningIndex("/ws/root/x", roots, "/"), 0);
    assert.equal(findLongestOwningIndex("/ws/none/x", roots, "/"), -1);
    assert.equal(findLongestOwningRoot("/ws/none/x", roots, "/"), null);
    assert.equal(findLongestOwningIndex(null, roots, "/"), -1);
  });

  it("多余尾分隔符 / 扩展前缀的登记根不得凭长度赢过嵌套子工作区", () => {
    // 回归（2026-09-18 实测）：比长度若不过身份键，`/ws/root////` 会赢过 `/ws/root/a`。
    const weird = ["/ws/root////", "/ws/root/a"];
    assert.equal(findLongestOwningRoot("/ws/root/a/s", weird, "/"), "/ws/root/a");
    assert.equal(findLongestOwningRoot("/ws/root/x", weird, "/"), "/ws/root////");
  });

  it("realpath 与大小写口径贯通到「谁更具体」的比较", () => {
    const realpath = (path) => (path.startsWith("/var/") ? `/private${path}` : path);
    const nested = ["/var/ws", "/var/ws/sub"];
    assert.equal(findLongestOwningRoot("/var/ws/sub/s1", nested, "/", { realpath }), "/var/ws/sub");
    assert.equal(
      findLongestOwningRoot("/WS/ROOT/a/s", ["/ws/root", "/WS/ROOT/a"], "/", { platform: "darwin" }),
      "/WS/ROOT/a",
    );
  });
});
