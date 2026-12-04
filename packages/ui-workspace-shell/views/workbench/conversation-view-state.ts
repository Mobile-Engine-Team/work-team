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
  if (message.status !== "completed" || !message.result?.dynamic?.complete || !canPreviewAnswer(message)) {
    return false;
  }
  const dynamic = message.result.dynamic;
  const datasets = dynamic.datasets || {};
  const refs = Object.values(dynamic.sections || {}).flatMap((section) => section.dataRefs || []);
  // Match backend CanPinBoard: data-bound boards need dataset bindings, not an empty shell.
  if (refs.length > 0) return refs.every((id) => !!datasets[id]);
  return Object.keys(datasets).length > 0 || !hasDataBoundBoard(dynamic);
}

function hasDataBoundBoard(dynamic: NonNullable<Message["result"]>["dynamic"]) {
  if (!dynamic) return false;
  return Object.values(dynamic.sections || {}).some((section) => {
    const surface = section.surface as { components?: { component?: string }[] } | undefined;
    return surface?.components?.some((node) =>
      ["DataTable", "List", "RecordList", "ComparisonTable"].includes(String(node.component || "")),
    );
  });
}
