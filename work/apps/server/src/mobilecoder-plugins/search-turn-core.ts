import { z } from "zod";
import { SEARCH_ERRORS, SEARCH_TOOL_NAME, searchToolRequestSchema, searchResultSchema, type SearchErrorCode, type SearchRequest, type SearchToolRequest } from "@openwork/types/search-contract";
import { localTimeSnapshot, type LocalTimeSnapshot } from "./local-time-core.js";

// Read the engine transcript, never model-supplied session/turn IDs. Unknown
// SDK fields are stripped at this boundary; missing identity fails closed.
const partSchema = z.object({
  type: z.string(), text: z.string().optional(), synthetic: z.boolean().optional(), ignored: z.boolean().optional(),
  callID: z.string().optional(), tool: z.string().optional(),
  state: z.object({ status: z.string(), input: z.record(z.string(), z.unknown()).optional(), output: z.string().optional(), error: z.string().optional(), time: z.object({ start: z.number().finite().nonnegative() }).optional() }).optional(),
});
const messagesSchema = z.array(z.object({
  info: z.object({ id: z.string(), sessionID: z.string(), role: z.enum(["user", "assistant"]), parentID: z.string().optional(), time: z.object({ created: z.number() }) }),
  parts: z.array(partSchema),
}));
export type SearchTranscriptClient = {
  session: {
    messages: (
      params: { sessionID: string; directory: string },
      options: { signal: AbortSignal },
    ) => Promise<{ data?: unknown }>;
  };
  app?: {
    log: (params: { service: string; level: "debug"; message: string; extra: Record<string, unknown> }) => Promise<unknown>;
  };
};
export type SearchToolContext = { sessionID: string; messageID: string; callID: string; directory: string; abort: AbortSignal };

export function searchToolError(code: SearchErrorCode): Error {
  return new Error(`${code}: ${SEARCH_ERRORS[code][1]}`);
}

function parseJson(text: string | undefined): unknown {
  try { return text === undefined ? undefined : JSON.parse(text); } catch { return undefined; }
}

type DateInput = Pick<SearchToolRequest, "freshness" | "timeZone" | "timeRange">;
function dateInput(input: SearchToolRequest): DateInput | undefined {
  if (input.timeRange) return { timeRange: input.timeRange };
  if (input.freshness) return { freshness: input.freshness, timeZone: input.timeZone };
  return undefined;
}
function dateKey(input: DateInput | undefined): string | undefined {
  if (input?.timeRange) return `${Date.parse(input.timeRange.start)}/${Date.parse(input.timeRange.end)}`;
  if (input?.freshness) return `${input.freshness}/${input.timeZone ?? "host"}`;
  return undefined;
}
const normalizedQuery = (query: string) => query.trim().replace(/\s+/g, " ").toLowerCase();
// These failures can be repaired by changing invalid arguments or completing a
// prerequisite. Provider failures must not trigger automatic same-query retries.
const repairableErrors = new Set([
  "SEARCH_INVALID_REQUEST", "SEARCH_TIME_REQUIRED", "SEARCH_TIME_SCOPE_UNSUPPORTED",
  "SEARCH_TIME_RANGE_UNSUPPORTED", "SEARCH_TIME_RANGE_TOO_LONG", "SEARCH_TIME_RANGE_IN_FUTURE",
  "SEARCH_TIME_ZONE_INVALID", "SEARCH_TURN_BUSY", "SEARCH_CONTEXT_UNAVAILABLE",
  // Old records applied this stop to the entire turn, so cannot stop a query.
  "SEARCH_TURN_STOPPED",
]);

function midnight(instant: number, zone: string, daysBack = 0): number {
  const offset = zone.match(/^([+-])(\d{2}):(\d{2})$/);
  if (offset) {
    if (Number(offset[2]) > 23 || Number(offset[3]) > 59) throw searchToolError("SEARCH_TIME_ZONE_INVALID");
    const milliseconds = (Number(offset[2]) * 60 + Number(offset[3])) * 60_000 * (offset[1] === "+" ? 1 : -1);
    const shifted = new Date(instant + milliseconds);
    return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - daysBack) - milliseconds;
  }
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const fields = (value: number) => Object.fromEntries(formatter.formatToParts(value).map(part => [part.type, part.value]));
  const local = fields(instant);
  const target = Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day) - daysBack);
  // Resolve the offset at midnight itself, including DST changes during today.
  let result = target;
  for (let step = 0; step < 3; step++) {
    const actual = fields(result);
    const wall = Date.UTC(Number(actual.year), Number(actual.month) - 1, Number(actual.day), Number(actual.hour), Number(actual.minute), Number(actual.second));
    if (wall === target) return result;
    result += target - wall;
  }
  throw searchToolError("SEARCH_TIME_ZONE_INVALID");
}

export function prepareSearchTurn(rawMessages: unknown, input: SearchToolRequest, context: SearchToolContext, clock: Pick<LocalTimeSnapshot, "unixMs" | "timezone"> = localTimeSnapshot()): SearchRequest {
  const parsed = messagesSchema.safeParse(rawMessages);
  if (!parsed.success) throw searchToolError("SEARCH_CONTEXT_UNAVAILABLE");
  const messages = parsed.data.filter(message => message.info.sessionID === context.sessionID)
    .sort((a, b) => a.info.time.created - b.info.time.created || a.info.id.localeCompare(b.info.id));
  const current = messages.find(message => message.info.id === context.messageID && message.info.role === "assistant");
  const parentIndex = messages.findIndex(message => message.info.id === current?.info.parentID && message.info.role === "user");
  if (!current || parentIndex < 0) throw searchToolError("SEARCH_CONTEXT_UNAVAILABLE");
  const realUser = (message: typeof current) => message.info.role === "user" && message.parts.some(part => !part.synthetic && !part.ignored && (part.type === "file" || (part.type === "text" && part.text?.trim())));
  // Synthetic compaction continuations belong to the preceding real user turn.
  const turn = messages.slice(0, parentIndex + 1).reverse().find(realUser);
  if (!turn) throw searchToolError("SEARCH_CONTEXT_UNAVAILABLE");
  const start = messages.indexOf(turn);
  const next = messages.findIndex((message, index) => index > start && realUser(message));
  const history = messages.slice(start, next < 0 ? undefined : next);
  const currentPart = current.parts.find(part => part.tool === SEARCH_TOOL_NAME && part.callID === context.callID);
  const searches = history.flatMap(message => message.parts.filter(part => part.tool === SEARCH_TOOL_NAME
    && !(message.info.id === context.messageID && part.callID === context.callID)).map(part => ({ part, created: message.info.time.created })));
  // v1.16.2 does not preserve context.metadata on tool errors. Derive state
  // solely from the error/input and complete structured outputs it does save.
  let lastDate: DateInput | undefined;
  const attempts = searches.flatMap(({ part, created }) => {
    const previous = searchToolRequestSchema.safeParse(part.state?.input);
    if (!previous.success || normalizedQuery(previous.data.query) !== normalizedQuery(input.query)) return [];
    lastDate = dateInput(previous.data) ?? lastDate;
    return [{
      state: part.state, key: dateKey(lastDate), started: part.state?.time?.start ?? created,
      result: searchResultSchema.safeParse(part.state?.status === "completed" ? parseJson(part.state.output) : undefined),
    }];
  });
  // Preserve an explicitly requested date when only this query's arguments are
  // dropped. Never inherit dates inferred from task prose by the old guard.
  const date = dateInput(input) ?? lastDate;
  const related = attempts.filter(attempt => date && attempt.key === dateKey(date));
  if (related.some(attempt => {
    const code = attempt.state?.error?.match(/\b(SEARCH_[A-Z_]+):/)?.[1];
    return attempt.state?.status === "error" && (!code || !repairableErrors.has(code));
  })) throw searchToolError("SEARCH_QUERY_STOPPED");
  if (related.some(attempt => attempt.state?.status === "running" || attempt.state?.status === "pending")) throw searchToolError("SEARCH_TURN_BUSY");
  const priorRange = related.flatMap(attempt => attempt.result.success && attempt.result.data.requestedTimeRange ? [attempt.result.data.requestedTimeRange] : [])[0];
  let range = priorRange ?? date?.timeRange;
  if (date?.freshness && !priorRange) {
    // 引擎保存的开始时间是本次内部时钟，错误、更参及压缩续接后也可恢复。
    // 旧记录缺少工具时间时使用其 assistant 创建时间，不依赖 local_time 或第二份状态。
    const cutoff = related[0]?.started ?? currentPart?.state?.time?.start ?? current.info.time.created;
    if (cutoff > clock.unixMs) throw searchToolError("SEARCH_TIME_RANGE_IN_FUTURE");
    try {
      const zone = date.timeZone ?? clock.timezone;
      const today = midnight(cutoff, zone);
      const relative = date.freshness;
      range = {
        start: new Date(relative === "today" ? today : relative === "yesterday" ? midnight(cutoff, zone, 1) : cutoff - Number(relative.slice(0, -1)) * 86_400_000).toISOString(),
        end: new Date(relative === "yesterday" ? today - 1 : cutoff).toISOString(),
      };
    } catch { throw searchToolError("SEARCH_TIME_ZONE_INVALID"); }
  }
  return { query: input.query, scope: input.scope, count: input.count, ...(range ? { timeRange: range } : {}) };
}
