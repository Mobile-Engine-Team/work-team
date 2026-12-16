import { describe, expect, it } from "bun:test";
import { Marked } from "marked";
import { Window } from "happy-dom";
import { markdownAutolinkTokenizer } from "./markdown-autolinks";

const parser = new Marked({ gfm: true, tokenizer: markdownAutolinkTokenizer });
const document = new Window().document;

function render(source: string) {
  const host = document.createElement("div");
  host.innerHTML = parser.parse(source, { async: false });
  return host;
}

describe("正文裸链接的中文边界", () => {
  for (const punctuation of "，。！？；：、（）【】［］｛｝《》〈〉「」『』“”‘’…") {
    it(`在 ${punctuation} 前结束链接，后续内容继续作为正文解析`, () => {
      const host = render(`已打开 https://example.com${punctuation}窗口 **已就绪**`);
      expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
      expect(host.querySelector("a")?.textContent).toBe("https://example.com");
      expect(host.textContent).toBe(`已打开 https://example.com${punctuation}窗口 已就绪\n`);
      expect(host.querySelector("strong")?.textContent).toBe("已就绪");
    });
  }

  it("多个相邻网址、www 前缀和邮箱保留各自边界", () => {
    const host = render("https://example.com，https://other.example/path。www.example.com；a@example.com。");
    expect(Array.from(host.querySelectorAll("a"), (a) => a.getAttribute("href"))).toEqual([
      "https://example.com", "https://other.example/path", "http://www.example.com", "mailto:a@example.com",
    ]);
  });

  for (const url of [
    "https://example.com/中文?q=你好&lang=zh#章节",
    "https://www.例子.中国/文档",
    "https://example.com/a(b)",
    "https://example.com/a,b;c:d!e?x=1&y=2",
    "https://example.com/%EF%BC%8C?q=%E3%80%82",
  ]) {
    it(`保留合法网址 ${url}`, () => {
      const host = render(`${url}，结束`);
      const anchor = host.querySelector("a");
      expect(decodeURI(anchor?.getAttribute("href") ?? "")).toBe(decodeURI(url));
      expect(anchor?.textContent).toBe(url);
    });
  }

  it("中文边界前仍使用原有英文标点和括号规则", () => {
    const host = render("(https://example.com/a(b)).，结束");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a(b)");
    expect(host.textContent).toBe("(https://example.com/a(b)).，结束\n");
  });

  it("显式链接与尖括号链接保留地址内的中文标点", () => {
    const url = "https://example.com/章节（一）?q=你好，世界";
    const host = render(`[文档](${url})\n\n<${url}>\n\n[引用][ref]\n\n[ref]: ${url}`);
    expect(Array.from(host.querySelectorAll("a"), (a) => decodeURI(a.getAttribute("href") ?? "")))
      .toEqual([url, url, url]);
  });

  it("代码、图片地址和 HTML 属性不应用裸链接规则", () => {
    const url = "https://example.com/图片，原图.png";
    const host = render(`\`${url}\`\n\n\`\`\`text\n${url}\n\`\`\`\n\n![图](${url})\n\n<a href="${url}">显式 HTML</a>`);
    expect(Array.from(host.querySelectorAll("code"), (code) => code.textContent)).toEqual([url, `${url}\n`]);
    expect(decodeURI(host.querySelector("img")?.getAttribute("src") ?? "")).toBe(url);
    expect(host.querySelector("a")?.getAttribute("href")).toBe(url);
  });
});
