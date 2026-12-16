import { useState } from "react";

type TextVersion = { data: string; updatedAt: number | null };
type Draft = { identity: string; base: TextVersion; value: string };

/** A user draft keeps the version it was based on, even while the preview refreshes. */
export function useArtifactTextDraft(identity: string, source: TextVersion | undefined) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const active = draft?.identity === identity && draft.value !== draft.base.data ? draft : null;
  return {
    value: active ? active.value : source?.data ?? "",
    baseUpdatedAt: active ? active.base.updatedAt : source?.updatedAt ?? null,
    changedExternally: active !== null && source !== undefined && source.updatedAt !== active.base.updatedAt,
    change: (value: string) => {
      const base = active?.base ?? source;
      if (base) setDraft({ identity, base, value });
    },
    reset: () => setDraft(null),
  };
}
