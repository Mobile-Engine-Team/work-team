"use client"

import { Search } from "lucide-react"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
} from "@/components/ui/chain-of-thought"
import {
  Source,
  SourceContent,
  SourceTrigger,
} from "@/components/ui/source"
import type { WebSearchToolPart } from "@/lib/build-in-tools"
import { Tool } from "@/components/ui/tool"
import { parseSearchToolOutput, searchToolErrorMessage } from "@/lib/websearch-results"
import { t } from "@/i18n"

interface WebsearchToolProps {
  part: WebSearchToolPart
}

export function WebsearchTool({ part }: WebsearchToolProps) {
  if (part.state === "output-error") {
    if (part.toolName === "mobilework_search") return <p role="alert" className="text-sm text-destructive">{searchToolErrorMessage(part.errorText) ?? t("tool.search.invalid_response")}</p>
    return <Tool toolPart={part} />
  }

  if (part.state !== "output-available") {
    return <Tool toolPart={part} />
  }

  const { results, search, error } = parseSearchToolOutput(part.output, part.toolName)
  if (error) return <p role="alert">{t("tool.search.invalid_response")}</p>

  return (
    <ChainOfThought>
      <ChainOfThoughtStep>
        <ChainOfThoughtTrigger leftIcon={<Search className="size-4" />}>
          {search ? t("tool.search.provider") : t("tool.search.title")} · {part.input.query}
        </ChainOfThoughtTrigger>
        <ChainOfThoughtContent>
          {search && <div className="text-sm text-muted-foreground">
            <p>{t("tool.search.returned", { count: search.returnedCount })}</p>
            {search.requestedTimeRange && <p>{t("tool.search.range")} {search.requestedTimeRange.start} — {search.requestedTimeRange.end}</p>}
            {search.warnings.map((warning) => <p key={warning}>{warning}</p>)}
          </div>}
          {!search && !results.length && <p>{t("tool.search.no_candidates")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {results.map((result) => (
              <Source href={result.url} key={result.url}>
                <SourceTrigger showIcon />
                <SourceContent
                  title={result.title}
                  description={[result.publishedAt, result.description].filter(Boolean).join(" · ")}
                />
              </Source>
            ))}
          </div>
        </ChainOfThoughtContent>
      </ChainOfThoughtStep>
    </ChainOfThought>
  )
}
