import { useState } from "react";
import { z } from "zod";
import { useTeam, useTeamAction, useTeamQuery } from "../../team/client";
import { Action, Failure, Modal, Textarea } from "../../team/ui";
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

/** 长期记忆 — 从个人设置中的记忆能力抽成资源独立页。 */
export function LibraryMemoryPage() {
  const { workspace, user } = useTeam();
  const pref = useTeamQuery(["preferences", user.id], () =>
    request(workspace.id, "/preferences", Pref),
  );
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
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
          <div className="res-page-intro"><h2>记住你的工作习惯</h2><p>记录常用背景、表达偏好和长期约定。内容仅自己可见，与账号设置中的记忆同步保存。</p></div>
          {notice && <p role="status">{notice}</p>}
          <section>
            <header>
              <h3>记忆内容</h3>
              {editor === null ? (
                <Action disabled={!draft} onClick={() => setEditor(draft?.memory || "")}>
                  编辑记忆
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
                      void save.mutateAsync({ memory: editor.trim() }).then(() => { setEditor(null); setNotice("记忆已保存"); }).catch(() => undefined);
                    }}
                  >
                    保存
                  </Action>
                </div>
              )}
            </header>
            {editor === null ? (
              <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6 }}>
                {pref.isPending ? "正在读取记忆…" : draft?.memory?.trim() || "还没有记忆。添加你的工作背景、常用偏好，让长期约定有处可查。"}
              </p>
            ) : (
              <Textarea
                aria-label="长期记忆"
                rows={12}
                maxLength={2000}
                placeholder="例如：我负责产品设计；汇报时先给结论；涉及排期时使用北京时间。"
                value={editor}
                onChange={(event) => setEditor(event.target.value)}
              />
            )}
            <div className="res-memory-hint"><span>{(editor ?? draft?.memory ?? "").length} / 2000 字符</span>{editor === null && draft?.memory && <button type="button" disabled={busy} onClick={() => setClearing(true)}>清空记忆</button>}</div>
          </section>
          <section><header><h3>适合记录什么？</h3></header><p style={{ fontSize: 13, lineHeight: 1.9, color: "var(--mw-gray-3)", margin: 0 }}>工作背景与职责、常用术语、输出格式、协作习惯和需要长期保留的约定。你可以随时编辑或清空内容。</p></section>
        </div>
      </div>
      {clearing && <Modal title="清空记忆" onClose={() => { if (!busy) setClearing(false); }}><p>确定清空全部记忆？此操作无法撤销。</p><Failure error={save.error}/><div className="team-actions"><Action disabled={busy} onClick={() => setClearing(false)}>取消</Action><Action primary disabled={busy} onClick={() => { void save.mutateAsync({ memory: "" }).then(() => { setClearing(false); setNotice("记忆已清空"); }).catch(() => undefined); }}>确认清空</Action></div></Modal>}
    </div>
  );
}
