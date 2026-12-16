import { SEARCH_LIMITS, type SearchResult } from "@openwork/types/search-contract";

/** 按 Unicode 字符缩短；有足够上下文时优先停在完整句子，省略标记计入上限。 */
export function shortenSearchSnippet(text: string, limit: number): string {
  const chars = [...text];
  if (chars.length <= limit) return text;
  if (limit < 2) return "";
  const prefix = chars.slice(0, limit - 1).join("");
  const sentences = [...prefix.matchAll(/(?:[。！？]|[.!?](?:\s|$))/gu)];
  const last = sentences.at(-1);
  const end = last && last.index + last[0].length >= prefix.length * 0.6 ? last.index + last[0].length : prefix.length;
  return `${prefix.slice(0, end).trimEnd()}…`;
}

/** 只收缩摘要；用 UTF-8 实际体积找能容纳全部来源的最大共同字符上限。 */
export function fitSearchSnippets(texts: string[], maximum: number, budget: number, render: (snippets: string[]) => string): string {
  const at = (limit: number) => render(texts.map(text => shortenSearchSnippet(text, limit)));
  const full = at(maximum);
  if (Buffer.byteLength(full, "utf8") <= budget) return full;
  let lower = 0, upper = maximum;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    if (Buffer.byteLength(at(middle), "utf8") <= budget) lower = middle;
    else upper = middle - 1;
  }
  return at(lower);
}

/** 持久化预算优先保留所选来源，极端长 URL 等元数据本身超限时才移除末尾来源。 */
export function fitSearchResultBudget(result: SearchResult): SearchResult {
  if (Buffer.byteLength(JSON.stringify(result), "utf8") <= SEARCH_LIMITS.outputBytes) return result;
  result.warnings.push("受结果长度限制，摘要已缩短；来源标题、网址和时间依据优先保留。");
  const original = result.results.map(item => item.snippet);
  fitSearchSnippets(original, SEARCH_LIMITS.snippetCharacters, SEARCH_LIMITS.outputBytes, snippets => {
    result.results.forEach((item, index) => { item.snippet = snippets[index]; });
    return JSON.stringify(result);
  });
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > SEARCH_LIMITS.outputBytes) {
    result.warnings.push("来源信息本身超过结果长度限制，仅展示部分来源。");
    while (result.results.length && Buffer.byteLength(JSON.stringify(result), "utf8") > SEARCH_LIMITS.outputBytes) {
      result.results.pop(); result.excludedCounts.outputBudget++; result.returnedCount = result.results.length;
    }
  }
  return result;
}
