/** @jsxImportSource react */
import { useEffect, useState } from "react";

import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { describeSessionError } from "@/react-app/domains/session/errors/session-error-classifier";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { useEngineClient } from "@/react-app/domains/shared/use-engine-client";
import { useActiveWorkspaceRoot } from "@/react-app/domains/shared/use-workspace-root";
import { useLocal } from "@/react-app/kernel/local-provider";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { unwrap } from "@/app/lib/opencode";
import { MwButton, MwPageTitle, MwSwitch } from "../kit";
import { MemoryManageDialog } from "../components/memory-manage-dialog";
import { MwConfirmDialog } from "../components/mw-confirm-dialog";
import {
  clearMemoryDoc,
  fetchSessionTranscript,
  abortActiveMemoryGenerations,
  generateConversationMemory,
  isHiddenMemorySession,
  readGenerationEnabled,
  readMemoryDoc,
  writeGenerationEnabled,
  writeMemoryDoc,
  type MemoryDoc,
} from "../lib/conversation-memory";
import { enqueueMemoryGeneration } from "../lib/memory-generation-queue";
import { withConversationMemoryRun } from "@/react-app/domains/shared/conversation-memory-runs";

const EMPTY_DOC: MemoryDoc = { content: "", updatedAt: null };

/** 相对时间:刚刚 / N 分钟前 / N 小时前 / N 天前 / 具体日期。 */
function formatRelative(ms: number | null): string {
  if (!ms) return "";
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return t("mw_settings.memory.just_now");
  if (min < 60) return t("mw_settings.memory.minutes_ago", { count: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t("mw_settings.memory.hours_ago", { count: hr });
  const day = Math.floor(hr / 24);
  if (day < 30) return t("mw_settings.memory.days_ago", { count: day });
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 记忆(真实实现,PRD §3.3 / R4)。开关控制生成、预览卡片来自真实 MEMORY 文档、
 * 管理弹窗支持编辑/重置。生成为真实 LLM 调用(临时会话摘要),既可「从最近对话更新」
 * 手动触发,也在会话结束时由 useConversationMemoryAutogen 自动增量更新。
 */
export function MemoryPage() {
  const accountId = useAccountId();
  // 当前活动工作区的 per-workspace client。
  const client = useEngineClient();
  const workspaceRoot = useActiveWorkspaceRoot();
  const workspaceId = useOpenworkStore((state) => state.activeWorkspaceId);
  const local = useLocal();
  // 记忆生成用「当前工作区已选中的模型」(已知可达),避免回退到不可达的全局默认。
  const memoryModel =
    (workspaceId ? local.prefs.workspaceModelById[workspaceId] : null) ?? local.prefs.defaultModel ?? null;

  const [enabled, setEnabled] = useState(true);
  const [doc, setDoc] = useState<MemoryDoc>(EMPTY_DOC);
  const [manageOpen, setManageOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([readGenerationEnabled(accountId), readMemoryDoc(accountId)]).then(
      ([en, d]) => {
        if (!alive) return;
        setEnabled(en);
        setDoc(d);
      },
    );
    return () => {
      alive = false;
    };
  }, [accountId]);

  const toggleEnabled = (next: boolean) => {
    setEnabled(next);
    void writeGenerationEnabled(accountId, next);
  };

  const manualGenerate = async () => {
    if (!workspaceRoot) {
      toast(t("mw_settings.memory.no_conversation"));
      return;
    }
    if (!client) {
      toast.error(t("mw_settings.memory.service_unavailable"), { description: t("mw_settings.common.try_again") });
      return;
    }
    setGenerating(true);
    try {
      // 列出工作空间中最近的非临时会话，取最近 5 个
      const sessions = unwrap(
        await client.session.list({ directory: workspaceRoot, roots: true, limit: 5 }),
      );
      const recentIds = sessions
        .filter((s) => !isHiddenMemorySession(s))
        .slice(0, 5)
        .map((s) => s.id);

      const [sourceSessionId] = recentIds;
      if (!sourceSessionId) {
        toast(t("mw_settings.memory.no_conversation"));
        return;
      }

      // 拉取所有候选会话的转写并合并
      const transcripts = await Promise.all(
        recentIds.map((id) =>
          fetchSessionTranscript(client, id, workspaceRoot).catch(() => ""),
        ),
      );
      const combined = transcripts.filter((t) => t.trim()).join("\n\n");
      if (!combined.trim()) {
        toast(t("mw_settings.memory.empty_conversation"));
        return;
      }

      // 与自动生成共用串行队列:不会与一次进行中的自动生成并发写同一记忆文档
      // (生成中按钮持续转圈,排队等待也算在内)。
      const res = await enqueueMemoryGeneration(() =>
        // 手动生成与自动整理共用在途标记：否则它在引擎里同样让工作区 busy，而等待文案会写成
        // 「等待运行中的会话结束」——用户会去找一个不在会话列表里的任务。
        withConversationMemoryRun(workspaceId ?? "", () =>
          // 整理会话复用最近一次对话的目录：它最可能仍是热的，也不会新建产物目录（H4-01d(b)）。
          generateConversationMemory({
            client,
            accountId,
            workspaceRoot,
            sourceSessionId,
            transcript: combined,
            model: memoryModel,
          }),
          () => abortActiveMemoryGenerations(client),
        ),
      );
      if (res.ok) {
        setDoc(res.doc);
        toast.success(t("mw_settings.memory.updated"));
      } else if (res.reason === "no-model") {
        toast.error(t("mw_settings.memory.no_model"), { description: t("mw_settings.memory.no_model_description") });
      } else if (res.reason === "empty") {
        toast(t("mw_settings.memory.empty_conversation"));
      } else if (res.reason === "no-workspace") {
        toast.error(t("mw_settings.memory.no_workspace"));
      } else {
        toast.error(t("mw_settings.memory.generation_failed"), { description: res.message ? describeSessionError(res.message, res.message) : undefined });
      }
    } finally {
      setGenerating(false);
    }
  };

  const saveEdit = async (content: string) => {
    const next = await writeMemoryDoc(accountId, content);
    setDoc(next);
    toast.success(t("mw_settings.common.saved"));
  };

  const confirmReset = async () => {
    await clearMemoryDoc(accountId);
    setDoc(EMPTY_DOC);
    setResetOpen(false);
    setManageOpen(false);
    toast.success(t("mw_settings.memory.reset_success"));
  };

  const hasMemory = doc.content.trim().length > 0;

  return (
    <div className="flex flex-col gap-6 [font-family:var(--mw-font-family-cn)]">
      {/* 稿 1123:41599：标题 20/40 Semibold Gray1；PingFang SC */}
      <MwPageTitle className="leading-10 font-semibold">{t("mw_settings.memory.title")}</MwPageTitle>

      <div className="flex flex-col gap-4">
        {/* 稿 1123:41587：无卡底；标题 16 Semibold Gray1；说明 14/22 Gray3；开关 Color/success #22CE76 */}
        <div className="flex min-h-[58px] items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-[16px] font-semibold leading-[22px] text-[var(--mw-gray-1)]">
              {t("mw_settings.memory.generate")}
            </span>
            <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
              {t("mw_settings.memory.generate_description")}
            </span>
          </div>
          <MwSwitch
            aria-label={t("mw_settings.memory.generate")}
            checked={enabled}
            onCheckedChange={toggleEnabled}
            tone="success"
          />
        </div>

        {hasMemory ? (
          <button
            type="button"
            onClick={() => setManageOpen(true)}
            className="flex min-h-[80px] w-full items-start justify-between gap-5 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-4 text-left transition-colors hover:bg-[var(--mw-hover)]"
          >
            {/* 稿：正文 14/24 Gray2；右侧「来自对话」14/22 Gray2、「N前更新」12/20 Gray3 */}
            <p className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap text-[14px] font-normal leading-6 text-[var(--mw-gray-2)]">
              {doc.content}
            </p>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)]">
                {t("mw_settings.memory.from_conversation")}
              </span>
              <span className="text-[12px] font-normal leading-5 text-[var(--mw-gray-3)]">
                {t("mw_settings.memory.updated_from_conversation", { time: formatRelative(doc.updatedAt) })}
              </span>
            </div>
          </button>
        ) : (
          <div className="flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-4 text-[14px] font-normal leading-6 text-[var(--mw-gray-2)]">
            <span>
              {t("mw_settings.memory.empty")}{" "}
              {enabled ? t("mw_settings.memory.empty_enabled") : t("mw_settings.memory.empty_disabled")}
            </span>
            <MwButton
              variant="ghost"
              size="sm"
              className="text-[14px] leading-[22px] text-[var(--mw-brand)]"
              disabled={generating}
              onClick={() => void manualGenerate()}
            >
              {generating ? t("mw_settings.memory.updating") : t("mw_settings.memory.update_from_recent")}
            </MwButton>
          </div>
        )}
      </div>

      <MemoryManageDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        doc={doc}
        onSave={saveEdit}
        onRequestReset={() => setResetOpen(true)}
      />
      <MwConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title={t("mw_settings.memory.reset_title")}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("mw_settings.memory.reset_warning")}</span>
            <span>
              {t("mw_settings.memory.reset_description")}
            </span>
          </span>
        }
        confirmLabel={t("mw_settings.common.reset")}
        tone="danger"
        onConfirm={() => void confirmReset()}
      />
    </div>
  );
}
