import { isGuardApproval, isGuardApprovalEvent, isGuardApprovalReply, type GuardApprovalEvent } from "@openwork/types/venusguard-approval";
import { venusguardRequest, type VenusguardConnection } from "@/react-app/domains/shared/venusguard/http";

export type GuardConnection = VenusguardConnection;
export class GuardHttpError extends Error {
  constructor(readonly status: number) { super(`VenusGuard HTTP ${status}`); }
}
export async function guardRequest(connection: GuardConnection, path: string, signal: AbortSignal, decision?: "allow" | "deny") {
  const response = await venusguardRequest(connection, `/api/v1/host/${path}`, {
    method: decision ? "POST" : "GET", body: decision ? { decision } : undefined,
    accept: decision ? "application/json" : "text/event-stream", signal,
  });
  if (!response.ok) throw new GuardHttpError(response.status);
  return response;
}
export async function replyGuardApproval(connection: GuardConnection, id: string, decision: "allow" | "deny", signal: AbortSignal) {
  const response = await guardRequest(connection, `approvals/${encodeURIComponent(id)}/reply`, signal, decision);
  const payload: unknown = await response.json();
  if (!isGuardApprovalReply(payload) || payload.data.approvalId !== id || payload.data.decision !== decision) throw new Error("Invalid approval reply");
  return payload.data;
}

/** 支持 UTF-8 分块、CRLF 和多行 data；忽略同一流中的审计事件。 */
export async function readApprovalStream(response: Response, onEvent: (event: GuardApprovalEvent) => void, onWarning: (reason: string) => void = reason => console.warn("[venusguard-approval]", reason)) {
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("Invalid approval stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let type = "";
  let data: string[] = [];
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Approval stream heartbeat expired")), 45_000); }),
      ]).finally(() => clearTimeout(timer));
      if (chunk.done) throw new Error("Approval stream closed");
      buffer += decoder.decode(chunk.value, { stream: true });
      if (buffer.length + data.join("").length > 128_000) throw new Error("Approval event too large");
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        if (line === "") {
          if (type.startsWith("approval.")) {
            let payload: unknown;
            try { payload = JSON.parse(data.join("\n")); }
            catch { onWarning("Invalid approval JSON"); type = ""; data = []; continue; }
            if (type === "approval.snapshot" && Array.isArray(payload)) {
              const valid = payload.filter(isGuardApproval);
              if (valid.length !== payload.length) onWarning("Invalid approval snapshot item");
              payload = valid;
            }
            const event: unknown = { type, data: payload };
            if (isGuardApprovalEvent(event)) onEvent(event);
            else onWarning("Invalid approval event");
          }
          type = ""; data = [];
        } else if (line.startsWith("event:")) type = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
