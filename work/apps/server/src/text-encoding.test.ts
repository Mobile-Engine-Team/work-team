import { describe, expect, test } from "bun:test";
import iconv from "iconv-lite";

import {
  decodeWorkspaceText,
  detectWorkspaceTextEncoding,
  encodeWorkspaceText,
  parseWorkspaceTextEncoding,
} from "./text-encoding.js";

const CHINESE_CSV = "用例分类,用例编号,用例名称\n权限验证,TC-PERM-001,uap管理员访问权限验证\n";

describe("detectWorkspaceTextEncoding", () => {
  test("UTF-8 无 BOM（含中文）", () => {
    expect(detectWorkspaceTextEncoding(new TextEncoder().encode(CHINESE_CSV))).toBe("utf-8");
  });

  test("UTF-8 BOM", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("a,b\n")]);
    expect(detectWorkspaceTextEncoding(bytes)).toBe("utf-8-bom");
  });

  test("UTF-16LE / UTF-16BE BOM", () => {
    expect(detectWorkspaceTextEncoding(new Uint8Array([0xff, 0xfe, 0x61, 0x00]))).toBe("utf-16le");
    expect(detectWorkspaceTextEncoding(new Uint8Array([0xfe, 0xff, 0x00, 0x61]))).toBe("utf-16be");
  });

  test("GBK（无 BOM，非合法 UTF-8）回退 gb18030", () => {
    expect(detectWorkspaceTextEncoding(iconv.encode(CHINESE_CSV, "gb18030"))).toBe("gb18030");
  });

  test("纯 ASCII 是合法 UTF-8", () => {
    expect(detectWorkspaceTextEncoding(new TextEncoder().encode("name,revenue\nAda,10\n"))).toBe("utf-8");
  });
});

describe("decodeWorkspaceText / encodeWorkspaceText 往返", () => {
  test.each([
    ["utf-8", new TextEncoder().encode(CHINESE_CSV)],
    ["utf-8-bom", new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(CHINESE_CSV)])],
    ["gb18030", iconv.encode(CHINESE_CSV, "gb18030")],
    ["utf-16le", Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(CHINESE_CSV, "utf16-le")])],
    ["utf-16be", Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(CHINESE_CSV, "utf16-be")])],
  ] as const)("%s 解码正确且写回字节逐位一致", (expected, bytes) => {
    const decoded = decodeWorkspaceText(bytes);
    expect(decoded.encoding).toBe(expected);
    expect(decoded.content).toBe(CHINESE_CSV);
    expect(Buffer.from(encodeWorkspaceText(decoded.content, decoded.encoding))).toEqual(Buffer.from(bytes));
  });

  test("UTF-8 BOM 被剥离、不进入文本", () => {
    const decoded = decodeWorkspaceText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]));
    expect(decoded.content).toBe("a");
  });
});

describe("parseWorkspaceTextEncoding", () => {
  test("缺省 utf-8", () => {
    expect(parseWorkspaceTextEncoding(undefined)).toBe("utf-8");
    expect(parseWorkspaceTextEncoding(null)).toBe("utf-8");
  });

  test("合法值原样通过", () => {
    expect(parseWorkspaceTextEncoding("gb18030")).toBe("gb18030");
    expect(parseWorkspaceTextEncoding("utf-16le")).toBe("utf-16le");
  });

  test("非法值 null", () => {
    expect(parseWorkspaceTextEncoding("latin1")).toBeNull();
    expect(parseWorkspaceTextEncoding(42)).toBeNull();
  });
});
