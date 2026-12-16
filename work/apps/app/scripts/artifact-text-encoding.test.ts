import { describe, expect, test } from "bun:test";

import { decodeTextWithEncoding } from "../src/react-app/domains/session/artifacts/text-encoding";

// 「用户分类,TC-PERM-001\n权限验证,管理员访问\n」的 GBK 字节（iconv 预先算出，避免引入编码依赖）。
const GBK_CSV_BYTES = [211,195,187,167,183,214,192,224,44,84,67,45,80,69,82,77,45,48,48,49,10,200,168,207,222,209,233,214,164,44,185,220,192,237,212,177,183,195,206,202,10];
const GBK_CSV_TEXT = "用户分类,TC-PERM-001\n权限验证,管理员访问\n";
// 「用户,1\n」的 UTF-16LE（含 BOM）。
const UTF16LE_BYTES = [255,254,40,117,55,98,44,0,49,0,10,0];

describe("decodeTextWithEncoding（远端 URL / /files/raw 兜底路径的文本解码）", () => {
  test("GBK 字节按 gb18030 解码，不产生 � 乱码", () => {
    const decoded = decodeTextWithEncoding(new Uint8Array(GBK_CSV_BYTES).buffer);
    expect(decoded.encoding).toBe("gb18030");
    expect(decoded.text).toBe(GBK_CSV_TEXT);
  });

  test("UTF-8 无 BOM（含中文）", () => {
    const text = "用例分类,TC-001\n";
    const decoded = decodeTextWithEncoding(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(decoded.encoding).toBe("utf-8");
    expect(decoded.text).toBe(text);
  });

  test("UTF-8 BOM 剥离", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62]);
    const decoded = decodeTextWithEncoding(bytes.buffer);
    expect(decoded.encoding).toBe("utf-8-bom");
    expect(decoded.text).toBe("a,b");
  });

  test("UTF-16LE BOM", () => {
    const decoded = decodeTextWithEncoding(new Uint8Array(UTF16LE_BYTES).buffer);
    expect(decoded.encoding).toBe("utf-16le");
    expect(decoded.text).toBe("用户,1\n");
  });
});
