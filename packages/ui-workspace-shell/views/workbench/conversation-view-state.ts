import type { Message } from "./schemas";
import { hasBoardSurface } from "./a2ui-contract";

/** Only validated data surfaces enter the board rail. Plain Markdown never does. */
export function canPreviewAnswer(message: Message) {
  const result = message.result;
  return (message.status === "running" || (message.status === "completed" && !!result?.dynamic?.complete)) &&
    !result?.action && !!result?.dynamic && hasBoardSurface(result.dynamic);
}

/** A streamed surface can be previewed, but cannot be saved before completion. */
export function canPinAnswer(message: Message) {
  return message.status === "completed" && !!message.result?.dynamic?.complete && canPreviewAnswer(message);
}
