export type ResultFileDeliveryMode = "source" | "outbox";

export const RESULT_FILE_DELIVERY_MODE_ENV = "MOBILEWORK_RESULT_FILE_DELIVERY_MODE";

export function resolveResultFileDeliveryMode(
  value: string | undefined = process.env[RESULT_FILE_DELIVERY_MODE_ENV],
): ResultFileDeliveryMode {
  return value?.trim().toLowerCase() === "source" ? "source" : "outbox";
}
