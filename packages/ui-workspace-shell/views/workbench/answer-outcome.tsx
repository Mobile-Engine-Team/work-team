import type { ReactNode } from "react";
import type { Result } from "./schemas";

export function hasAnswerBody(result: Result | null): boolean {
  if (!result) return false;
  if (result.markdown?.trim()) return true;
  if (!result.dynamic) return result.view.blocks.length > 0;
  const sections = result.dynamic.sections || {};
  if (Object.keys(sections).some((id) => !!sections[id])) return true;
  return !!result.dynamic.plan?.sections.some((s) => result.dynamic?.sections[s.id]);
}

export function AnswerOutcome({ failed, hasBody, notice, detail, retryLabel, onRetry, retryDisabled, children }: {
  failed: boolean; hasBody: boolean; notice: string; retryLabel: string;
  detail?: string;
  onRetry: () => void; retryDisabled: boolean; children: ReactNode;
}) {
  return <>
    {failed && <div className="wb-answer-failure" role="alert">
      <p>{notice}</p>
      {detail && <p>{detail}</p>}
      <button type="button" disabled={retryDisabled} onClick={onRetry}>{retryLabel}</button>
    </div>}
    {(!failed || hasBody) && children}
  </>;
}
