import { describe, expect, it } from "bun:test";
import { Marked } from "marked";
import markedShiki from "marked-shiki";

import { createInternalHtmlGate } from "./markdown-html-gate";

/**
 * markdown `html()` 渲染门（来源判定，P0-3 回归封口）。
 * 旧实现用内容嗅探（text.includes("data-mw-codeblock") 等）放行内部高亮 HTML，
 * 任意 markdown 源码伪造同样标记即可注入裸 HTML（经 artifacts/preview 渲染任意文件）。
 */

describe("createInternalHtmlGate", () => {
  it("未登记的 html token 一律丢弃（含伪造的内部标记）", () => {
    const { gate } = createInternalHtmlGate();
    expect(gate('<div data-mw-codeblock><img src=x onerror=alert(1)></div>')).toBe("");
    expect(gate('<pre data-openwork-shiki="true"><code>x</code></pre>')).toBe("");
    expect(gate("<script>alert(1)</script>")).toBe("");
    expect(gate("<b>普通裸 HTML</b>")).toBe("");
  });

  it("登记的内部 HTML 放行，且命中即消耗（重放丢弃）", () => {
    const { register, gate } = createInternalHtmlGate();
    const internal = register('<pre data-openwork-shiki="true"><code>const a = 1</code></pre>');
    expect(gate(internal)).toBe(internal);
    expect(gate(internal)).toBe("");
  });

  it("多个完全相同的代码块产物相同：按配额放行对应次数", () => {
    const { register, gate } = createInternalHtmlGate();
    const a = register("<pre>x</pre>");
    register("<pre>x</pre>");
    expect(gate(a)).toBe("<pre>x</pre>");
    expect(gate("<pre>x</pre>")).toBe("<pre>x</pre>");
    expect(gate("<pre>x</pre>")).toBe("");
  });

  it("归一 marked-shiki 追加的末尾换行（text 为 highlight 产物 + \\n）", () => {
    const { register, gate } = createInternalHtmlGate();
    const internal = register("<pre>code</pre>");
    expect(gate(internal + "\n")).toBe(internal + "\n");
    expect(gate(internal + "\n")).toBe("");
  });
});

describe("marked-shiki 接线契约（镜像 components/markdown/markdown.tsx 的 drop 模式接法）", () => {
  it("高亮产物经门放行；源码伪造标记的裸 HTML 被丢弃", async () => {
    const gate = createInternalHtmlGate();
    const marked = new Marked({ async: true, gfm: true, breaks: false, pedantic: false, silent: true });
    marked.use(
      markedShiki({
        highlight(code) {
          // 与 components/markdown/markdown.tsx 的 drop 模式一致：登记后再交 marked-shiki 改写为 html token。
          return gate.register(`<pre data-openwork-shiki="true"><code>${code}</code></pre>`);
        },
      }),
    );
    marked.use({
      renderer: {
        html({ text }) {
          return gate.gate(text);
        },
      },
    });

    const doc = [
      "<div data-mw-codeblock><img src=x onerror=alert(1)></div>",
      "",
      "```js",
      "const a = 1",
      "```",
    ].join("\n");
    const html = await marked.parse(doc, { async: true });
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<img");
    expect(html).toContain('data-openwork-shiki="true"');
    expect(html).toContain("const a = 1");
  });
});
