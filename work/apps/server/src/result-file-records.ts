export type ResultFileRecordDeliveryMode = "source" | "outbox" | "legacy";

export type ResultFileRecord = {
  deliveryMode: ResultFileRecordDeliveryMode;
  delivered: string[];
  outputPaths: string[];
};

type MessageLike = {
  info?: unknown;
  parts?: unknown[];
};

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}

function stringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") continue;
    const value = item.trim();
    if (value) seen.add(value);
  }
  return Array.from(seen);
}

function parseOutput(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function deliveryModeFromPart(state: unknown, output: unknown): ResultFileRecordDeliveryMode {
  const outputMode = objectField(output, "deliveryMode");
  if (outputMode === "source" || outputMode === "outbox") return outputMode;
  const metadataMode = objectField(objectField(state, "metadata"), "resultFileDeliveryMode");
  if (metadataMode === "source" || metadataMode === "outbox") return metadataMode;
  return "legacy";
}

/**
 * 从任务 transcript 提取成功完成的 `result_file` 记录。
 *
 * `delivered` 是 result_file 在实际 stat/copy 后写回的成功集合；`input` 与
 * `outputPaths` 只代表用户/Agent 曾请求登记，不能作为工作区外路径授权依据。
 */
export function collectResultFileRecords(messages: MessageLike[]): ResultFileRecord[] {
  const records: ResultFileRecord[] = [];
  for (const message of messages) {
    const parts = Array.isArray(message.parts) ? message.parts : [];
    for (const part of parts) {
      if (objectField(part, "type") !== "tool" || objectField(part, "tool") !== "result_file") continue;
      const state = objectField(part, "state");
      if (objectField(state, "status") !== "completed") continue;
      const output = parseOutput(objectField(state, "output"));
      if (!output || typeof output !== "object") continue;
      records.push({
        deliveryMode: deliveryModeFromPart(state, output),
        delivered: stringArray(objectField(output, "delivered")),
        outputPaths: stringArray(objectField(output, "outputPaths")),
      });
    }
  }
  return records;
}
