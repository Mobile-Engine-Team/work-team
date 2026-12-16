import { serverResponseModelStore } from "./server-file-scope.js";
import { splitSseFrames } from "./session-aggregate.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 响应名称属于用户这一轮，保留引擎的模型身份供发送、计费与自动模式判定。 */
export function projectResponseModelInfo<T>(info: T, readModel = serverResponseModelStore().read): T {
  if (!isRecord(info) || info.role !== "assistant" || typeof info.sessionID !== "string" || typeof info.parentID !== "string") return info;
  if (!isRecord(info.time) || typeof info.time.completed !== "number") return info;
  const model = readModel(info.sessionID, info.parentID);
  return model ? { ...info, responseModel: model } : info;
}

export function projectResponseModelMessages<T extends { info: unknown }>(messages: T[], readModelName = serverResponseModelStore().read): T[] {
  const names = new Map<string, string | null>();
  const readModel = (sessionId: string, turnId: string) => {
    const key = sessionId + ":" + turnId;
    if (!names.has(key)) names.set(key, readModelName(sessionId, turnId));
    return names.get(key) ?? null;
  };
  return messages.map((message) => ({ ...message, info: projectResponseModelInfo(message.info, readModel) }));
}

export function projectResponseModelPayload(value: unknown, readModel = serverResponseModelStore().read): unknown {
  if (Array.isArray(value)) return value.map((entry) => projectResponseModelPayload(entry, readModel));
  if (!isRecord(value) || !isRecord(value.info)) return value;
  return { ...value, info: projectResponseModelInfo(value.info, readModel) };
}

/** 在目录归属过滤之后投影，元信息随原消息完成事件下发，不增加请求。 */
export function createResponseModelSseTransform(readModel = serverResponseModelStore().read): TransformStream<string, string> {
  let buffer = "";
  const emit = (frame: string, controller: TransformStreamDefaultController<string>) => {
    const lines = frame.split(/\r?\n/);
    const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    let event: unknown;
    try { event = JSON.parse(data); } catch { controller.enqueue(frame + "\n\n"); return; }
    if (isRecord(event) && event.type === "message.updated" && isRecord(event.properties)) {
      const info = projectResponseModelInfo(event.properties.info, readModel);
      event = { ...event, properties: { ...event.properties, info } };
      controller.enqueue(lines.filter((line) => !line.startsWith("data:")).concat("data: " + JSON.stringify(event)).join("\n") + "\n\n");
    } else controller.enqueue(frame + "\n\n");
  };
  return new TransformStream({
    transform(chunk, controller) {
      const split = splitSseFrames(buffer + chunk);
      buffer = split.rest;
      for (const frame of split.frames) emit(frame, controller);
    },
    flush(controller) { if (buffer.trim()) emit(buffer, controller); },
  });
}
