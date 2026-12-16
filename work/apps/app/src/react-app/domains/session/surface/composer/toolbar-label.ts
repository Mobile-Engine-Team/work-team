import { isAutoModelRef } from "@openwork/mobilework-paths/constants";

import type { ModelRef } from "@/app/types";
import { resolveModelDisplayName } from "@/app/utils";

/** MasterGo toolbar selected-name cap: 20 characters, then “...”. */
export const COMPOSER_SELECTED_LABEL_MAX_CHARS = 20;

/** Selected expert name on the toolbar: 10 characters, then “...”. */
export const COMPOSER_EXPERT_LABEL_MAX_CHARS = 10;

export function truncateComposerSelectedLabel(
  text: string,
  maxChars = COMPOSER_SELECTED_LABEL_MAX_CHARS,
): string {
  const value = text.trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}...`;
}

export function composerToolbarExpertLabel(name: string): { full: string; display: string } {
  const full = name.trim();
  return {
    full,
    display: truncateComposerSelectedLabel(full, COMPOSER_EXPERT_LABEL_MAX_CHARS),
  };
}

export function composerModelBlocksSend(input: {
  modelUnavailable?: boolean;
  modelPreparing?: boolean;
}): boolean {
  return Boolean(input.modelUnavailable && !input.modelPreparing);
}

/** 「请选择模型」只给已选中、且已下架/不可用的模型；空选择仍走默认「自动」。 */
export function composerShowsPleaseSelectModel(input: {
  modelUnavailable?: boolean;
  modelPreparing?: boolean;
  model: ModelRef;
}): boolean {
  return composerModelBlocksSend(input) && input.model.modelID.trim().length > 0;
}

export function composerToolbarModelLabel(
  model: ModelRef,
  autoLabel: string,
  input?: { unavailable?: boolean },
): {
  full: string;
  display: string;
  selected: boolean;
} {
  if (input?.unavailable) {
    return { full: "", display: "", selected: false };
  }
  const modelID = model.modelID.trim();
  if (!modelID) {
    return { full: "", display: "", selected: false };
  }
  const full = isAutoModelRef(model) ? autoLabel : resolveModelDisplayName(modelID);
  return {
    full,
    display: truncateComposerSelectedLabel(full),
    selected: true,
  };
}
