import { useState } from "react";
import { z } from "zod";
import { useTeam, useTeamAction, useTeamQuery } from "../../team/client";
import { Action, Failure, Textarea } from "../../team/ui";
import { request } from "../../workbench/api";

const Pref = z.object({
  theme: z.string(),
  chat_size: z.number(),
  instructions: z.string(),
  memory: z.string(),
  tone: z.string(),
  loading_hints: z.boolean(),
  generate_memory: z.boolean(),
  version: z.number(),
});

/** 长期记忆 — 从个人设置中的记忆能力抽成能力库独立页。 */
export function LibraryMemoryPage() {
  const { workspace, user } = useTeam();
  const pref = useTeamQuery(["preferences", user.id], () =>
    request(workspace.id, "/preferences", Pref),
  );
  const [editor, setEditor] = useState<string | null>(null);
  const save = useTeamAction(async (change: Partial<z.infer<typeof Pref>>) => {
    if (!pref.data) throw Error("账号偏好尚未读取");
    await request(
      workspace.id,
      "/preferences",
      Pref,
      { ...pref.data, ...change },
      "PUT",
    );
    await pref.refetch();
  });

  const draft = pref.data;
  const busy = save.isPending || pref.isPending;

  return (
    <div className="lib-page">
      <header className="lib-page-header">
        <div className="lib-page-tabs">
          <button type="button" aria-current="page">
            长期记忆
          </button>
        </div>
      </header>
      <div className="lib-page-body">
        <div className="lib-panel">
          <Failure error={pref.error || save.error} retry={() => void pref.refetch()} />
          <section>
            <header>
              <h3>生成对话记忆</h3>
              <button
                type="button"
                className="mw-preference-switch"
                role="switch"
                aria-checked={!!draft?.generate_memory}
                aria-label="生成对话记忆"
                disabled={busy || !draft}
                onClick={() => save.mutate({ generate_memory: !draft?.generate_memory })}
              >
                <span />
              </button>
            </header>
            <p style={{ margin: 0, fontSize: 13, color: "var(--mw-gray-4)" }}>
              开启后，可把跨会话偏好沉淀为长期记忆，供后续任务复用。
            </p>
          </section>
          <section>
            <header>
              <h3>记忆内容</h3>
              {editor === null ? (
                <Action disabled={!draft} onClick={() => setEditor(draft?.memory || "")}>
                  编辑
                </Action>
              ) : (
                <div style={{ display: "flex", gap: 8 }}>
                  <Action disabled={busy} onClick={() => setEditor(null)}>
                    取消
                  </Action>
                  <Action
                    primary
                    disabled={busy || editor === (draft?.memory || "")}
                    onClick={() => {
                      void save.mutateAsync({ memory: editor.trim() }).then(() => setEditor(null));
                    }}
                  >
                    保存
                  </Action>
                </div>
              )}
            </header>
            {editor === null ? (
              <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6 }}>
                {draft?.memory?.trim() || "暂无手动记录。"}
              </p>
            ) : (
              <Textarea
                aria-label="长期记忆"
                rows={10}
                value={editor}
                onChange={(event) => setEditor(event.target.value)}
              />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
