export declare function createPromptMessageId(now?: number): string;

export declare function createPromptPartId(now?: number): string;

export declare function withStablePromptIds<Part extends object>(
  parts: readonly Part[],
  messageId?: string,
): {
  messageID: string;
  parts: Array<Part & { id: string }>;
};
