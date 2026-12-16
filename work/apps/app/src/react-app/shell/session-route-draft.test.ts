import { describe, expect, test } from "bun:test";

import { skillPromptRequestText } from "@/react-app/domains/shared/skill-display-names";
import { isSkillInvokeEnabled } from "@/react-app/domains/shared/skill-enablement";
import { draftToParts } from "./session-route-draft";
import type { ComposerDraft } from "@/app/types";

function skillDraft(skillId: string): ComposerDraft {
  return {
    mode: "prompt",
    parts: [
      { type: "skill", name: skillId },
      { type: "text", text: "帮我写纪要" },
    ],
    attachments: [],
    text: `[skill ${skillId}] 帮我写纪要`,
  };
}

describe("draftToParts disabled skills", () => {
  test("omits Load instructions for skills skillInvocable rejects", async () => {
    const result = await draftToParts(skillDraft("meeting-and-brief"), "", {
      skillInvocable: (id) => isSkillInvokeEnabled(id, {
        "meeting-and-brief": { installed: true, enabled: false },
      }),
    });
    expect(result.parts).toEqual([{ type: "text", text: "帮我写纪要" }]);
  });

  test("keeps Load instructions for enabled skills", async () => {
    const result = await draftToParts(skillDraft("meeting-and-brief"), "", {
      skillInvocable: (id) => isSkillInvokeEnabled(id, {
        "meeting-and-brief": { installed: true, enabled: true },
      }),
    });
    expect(result.parts).toEqual([
      { type: "text", text: skillPromptRequestText("meeting-and-brief") },
      { type: "text", text: "帮我写纪要" },
    ]);
  });
});
