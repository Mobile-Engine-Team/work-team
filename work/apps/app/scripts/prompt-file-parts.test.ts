import { describe, expect, it } from "bun:test";

import { firstLineLocalFileParts, normalizeFileUri, toFileUrl } from "../src/react-app/domains/session/sync/prompt-file-parts";

describe("正文中的本地路径边界", () => {
  it("UAT token 路径不吞入中文逗号之后的正文", () => {
    const parts = firstLineLocalFileParts(
      "token 文件为 C:\\Users\\17996\\.mobilework-uat\\report-token.json，当前安装目录为（填写目录）。只报告脱敏结果。",
      "C:/Users/17996/MobileWork-UAT",
    );
    expect(parts).toEqual([{
      type: "file", mime: "text/plain",
      url: "file:///C:/Users/17996/.mobilework-uat/report-token.json",
      filename: "report-token.json",
    }]);
  });

  it.each(["，", "。", "；", "：", "！", "？", "、", "）", "】"])("未引用路径在 %s 处结束", (punctuation) => {
    const parts = firstLineLocalFileParts(`文件：C:/资料/报告.md${punctuation}后续说明`, "C:/work");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.url).toBe(toFileUrl("C:/资料/报告.md"));
  });

  it.each(['"', "'", "`"])("%s 引用保留路径内的空格、标点和中文", (quote) => {
    const path = "C:/我的资料/报告，第一版.md";
    const parts = firstLineLocalFileParts(`读取 ${quote}${path}${quote}，只报告结果。`, "C:/work");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.url).toBe(toFileUrl(path));
  });

  it("引用的 POSIX 路径保留空格且不会把后续 URL 当作附件", () => {
    const parts = firstLineLocalFileParts('读取 "/home/user/my files/报告，第一版.md" https://example.com/file.txt', "/home/user");
    expect(parts.map(part => part.url)).toEqual([toFileUrl("/home/user/my files/报告，第一版.md")]);
  });

  it.each([
    "分析这个接口 GET /prod/portal/config/getConfigValue?configCode=callCenter HTTP/1.1",
    "分析这个接口 /prod/portal/config/getConfigValue?configCode=callCenter HTTP/1.1",
    "分析这个接口 /prod/portal/config/getConfigValue?configCode=callCenter",
  ])("Windows 工作区不把接口路径当作文件：%s", (text) => {
    for (const root of ["C:/Users/Lenovo/MobileWork", "C:\\Users\\Lenovo\\MobileWork"]) {
      expect(firstLineLocalFileParts(text, root)).toEqual([]);
    }
  });

  it("Windows 工作区仍识别带盘符的真实文件路径", () => {
    expect(firstLineLocalFileParts("读取 C:/Users/Lenovo/report.md", "C:/Users/Lenovo/MobileWork")[0]?.url)
      .toBe("file:///C:/Users/Lenovo/report.md");
  });

  it("Windows 工作区仍识别反斜杠盘符路径", () => {
    expect(firstLineLocalFileParts("读取 C:\\Users\\Lenovo\\report.md", "C:\\Users\\Lenovo\\MobileWork")[0]?.url)
      .toBe("file:///C:/Users/Lenovo/report.md");
  });

  it("POSIX 工作区仍识别裸绝对文件路径", () => {
    expect(firstLineLocalFileParts("读取 /home/user/report.md", "/home/user/work")[0]?.url)
      .toBe("file:///home/user/report.md");
  });
});

// draftToParts 给 @ 引用的工作区文件拼 file:// part 时统一走 toFileUrl。
// 历史 bug：直接 file:// 拼接 absolute，Windows 下保留反斜杠（C:\Users\…），且中文/空格
// 不编码，server 端 fileURLToPath 解析可能失败。这里钉死规范化行为。
describe("toFileUrl", () => {
  it("POSIX 路径：补全三斜杠，空格与中文逐段编码", () => {
    expect(toFileUrl("/tmp/my dir/报告.md")).toBe(`file:///tmp/my%20dir/${encodeURIComponent("报告.md")}`);
  });

  it("Windows 反斜杠路径：归一为正斜杠并补全三斜杠", () => {
    expect(toFileUrl("C:\\Users\\guang\\Desktop\\工作进展汇报.pptx")).toBe(
      `file:///C:/Users/guang/Desktop/${encodeURIComponent("工作进展汇报.pptx")}`,
    );
  });

  it("Windows 正斜杠路径：盘符冒号保持不编码", () => {
    expect(toFileUrl("C:/Users/x/note.md")).toBe("file:///C:/Users/x/note.md");
  });

  it("POSIX 简单路径不含编码噪音", () => {
    expect(toFileUrl("/home/user/workspace/notes.md")).toBe("file:///home/user/workspace/notes.md");
  });
});

// 气泡里的直传文件卡片（FileMessage）用 normalizeFileUri 把 part.url 还原成路径，
// 再按后缀匹配已核验产物目标。它是 toFileUrl 的逆操作（Windows 盘符路径会保留前导
// 斜杠，供后缀匹配用），若两端口径漂移，发送后的卡片就永远命不中工作区相对路径，
// 点击开预览会落空。
describe("normalizeFileUri", () => {
  it("还原 toFileUrl 的输出：Windows 反斜杠/中文路径归一为正斜杠并保留前导斜杠", () => {
    const path = "C:\\Users\\guang\\Desktop\\工作进展汇报.pptx";
    expect(normalizeFileUri(toFileUrl(path))).toBe("/C:/Users/guang/Desktop/工作进展汇报.pptx");
  });

  it("还原 toFileUrl 的输出：POSIX 带空格与中文路径逐段解码", () => {
    const path = "/home/user/my dir/报告.md";
    expect(normalizeFileUri(toFileUrl(path))).toBe(path);
  });

  it("Windows 盘符路径保留前导斜杠（供后缀匹配）", () => {
    expect(normalizeFileUri("file:///C:/Users/x/note.md")).toBe("/C:/Users/x/note.md");
  });

  it("非 file 协议返回空串", () => {
    expect(normalizeFileUri("https://example.com/a.md")).toBe("");
    expect(normalizeFileUri("data:text/plain;base64,QQ==")).toBe("");
  });

  it("非法输入返回空串", () => {
    expect(normalizeFileUri("not a url")).toBe("");
  });

  it("带主机名的 UNC 路径还原为 //host/path", () => {
    expect(normalizeFileUri("file://server/share/note.md")).toBe("//server/share/note.md");
  });

  it("localhost 主机视为本地路径", () => {
    expect(normalizeFileUri("file://localhost/C:/x/note.md")).toBe("/C:/x/note.md");
  });
});
