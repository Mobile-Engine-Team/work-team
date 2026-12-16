export function redactTelemetryText(text: string): string;
export function redactTelemetryValue(value: unknown): unknown;
export function telemetryIdentity(account: unknown): Record<string, string>;
export function readTelemetryIdentity(accountPath: string): Record<string, string>;
type Processor = { forceFlush(): Promise<void>; shutdown(): Promise<void> };
type SpanProcessor = Processor & {
  onStart: (...args: never[]) => void;
  onEnd: (...args: never[]) => void;
};
type LogProcessor = Processor & { onEmit: (...args: never[]) => void };
export type TelemetryProcessorSdk = {
  resourceFromAttributes(attributes: Record<string, string>): object;
  getSpan(context: unknown): object | undefined;
};
export function createTelemetryProcessors(options: TelemetryProcessorSdk & {
  readIdentity(): Record<string, string>;
}): {
  spanProcessor<T extends SpanProcessor>(next: T): Pick<T, keyof SpanProcessor>;
  logProcessor<T extends LogProcessor>(next: T): Pick<T, keyof LogProcessor>;
};
