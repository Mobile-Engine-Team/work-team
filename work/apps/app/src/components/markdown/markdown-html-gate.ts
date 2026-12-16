/**
 * markdown `html()` 渲染门的来源判定（替代内容嗅探）。
 *
 * 背景：`marked-shiki` 的 walkTokens 把高亮产物改写为 `type:"html"` 的 token
 * （`text` 为 highlight 返回值末尾追加一个 "\n"），随后经 marked 的 `html` 渲染器输出。
 * 旧的放行判据是内容嗅探（`text.includes("data-mw-codeblock")` 等）——任意 markdown
 * 源码伪造同样标记即可整块注入裸 HTML（审查 P0-3）。
 *
 * 本模块改为**来源判定**：highlight 产物先 `register` 登记，`html()` 只放行精确命中
 * 登记集合的 token 文本（命中即消耗一份配额）。伪造内容不在集合内，一律丢弃。
 * 同一文档出现多个完全相同的代码块时 highlight 产物相同，故用计数而非单次删除。
 */
export type InternalHtmlGate = {
  /** 登记一段内部生成的 HTML，原样返回以便链式使用。 */
  register: (html: string) => string;
  /** 渲染门：命中登记则放行（消耗一份配额），否则返回空串。 */
  gate: (tokenText: string) => string;
};

export function createInternalHtmlGate(): InternalHtmlGate {
  const counts = new Map<string, number>();
  return {
    register(html) {
      counts.set(html, (counts.get(html) ?? 0) + 1);
      return html;
    },
    gate(tokenText) {
      // marked-shiki 在 highlight 返回值末尾固定追加一个 "\n"，归一后再比对。
      const key = tokenText.endsWith("\n") ? tokenText.slice(0, -1) : tokenText;
      const remaining = counts.get(key) ?? 0;
      if (remaining <= 0) return "";
      if (remaining === 1) counts.delete(key);
      else counts.set(key, remaining - 1);
      return tokenText;
    },
  };
}
