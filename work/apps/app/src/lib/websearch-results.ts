import { SEARCH_ERRORS, searchResultSchema, type SearchResult } from "@openwork/types/search-contract"

export interface WebSearchResult {
  title: string
  url: string
  description?: string
  publishedAt?: string | null
}

const TITLE_PATTERN = /^Title:\s*(.+)$/m
const URL_PATTERN = /^URL:\s*(https?:\/\/\S+)$/m
const HIGHLIGHTS_PATTERN = /(?:^|\n)Highlights:\s*([\s\S]*?)(?:\n\[\.\.\.\]|$)/

export function parseWebSearchResults(output: string): WebSearchResult[] {
  if (output.trimStart().startsWith("{")) {
    const parsed = parseSearchToolOutput(output, "mobilework_search")
    if (parsed.error) throw new Error(parsed.error)
    return parsed.results
  }
  return output.split(/\n---\n/).flatMap((block) => {
    const title = block.match(TITLE_PATTERN)?.[1]?.trim()
    const url = block.match(URL_PATTERN)?.[1]?.trim()
    const description = block.match(HIGHLIGHTS_PATTERN)?.[1]?.trim()

    if (!url) {
      return []
    }

    try {
      return [
        {
          title: title && title !== "N/A" ? title : new URL(url).hostname,
          url,
          description,
        },
      ]
    } catch {
      return []
    }
  })
}

export type SearchToolOutput = { results: WebSearchResult[]; search: SearchResult | null; error: string | null }
export function searchToolErrorMessage(error: string): string | null {
  const code = error.match(/\bSEARCH_[A-Z_]+\b/)?.[0]
  return Object.entries(SEARCH_ERRORS).find(([name]) => name === code)?.[1][1] ?? null
}
export function parseSearchToolOutput(output: string, toolName: string): SearchToolOutput {
  if (toolName !== "mobilework_search") return { results: parseWebSearchResults(output), search: null, error: null }
  try {
    const parsed = searchResultSchema.safeParse(JSON.parse(output))
    if (parsed.success) return { search: parsed.data, error: null, results: parsed.data.results.map((item) => ({ title: item.title, url: item.url, description: item.snippet, publishedAt: item.publishedAt })) }
  } catch { /* A malformed new response is an error, never a successful empty legacy search. */ }
  return { results: [], search: null, error: "SEARCH_INVALID_RESPONSE" }
}
