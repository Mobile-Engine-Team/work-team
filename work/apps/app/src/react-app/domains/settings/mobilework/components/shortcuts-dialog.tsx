/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useLocal } from "@/react-app/kernel/local-provider";
import type { SendMessageShortcut } from "@/react-app/kernel/local-provider";
import { MwButton } from "../kit";
import { eventToCombo, formatCombo } from "../lib/shortcuts";

/**
 * 【快捷键设置】弹窗(设置 → 软件配置)。两条应用内快捷键均为真实生效:
 *   - 新建任务:录制任意组合键 → 写入 prefs.newTaskShortcut(session-route 消费)
 *   - 发送消息:Enter / ⌘·Ctrl+Enter 二选一 → prefs.sendMessageShortcut(编辑器消费)
 * 取消丢弃本次修改;保存覆盖并持久化 + toast。
 */
export function ShortcutsDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const local = useLocal();
  const [newTask, setNewTask] = useState(local.prefs.newTaskShortcut ?? "mod+n");
  const [sendShortcut, setSendShortcut] = useState<SendMessageShortcut>(
    local.prefs.sendMessageShortcut,
  );

  // 每次打开时用当前 prefs 重置草稿(取消后再打开不残留上次编辑)。
  useEffect(() => {
    if (props.open) {
      setNewTask(local.prefs.newTaskShortcut ?? "mod+n");
      setSendShortcut(local.prefs.sendMessageShortcut);
    }
  }, [props.open, local.prefs.newTaskShortcut, local.prefs.sendMessageShortcut]);

  const save = () => {
    local.setPrefs((previous) => ({
      ...previous,
      newTaskShortcut: newTask,
      sendMessageShortcut: sendShortcut,
    }));
    toast.success(t("mw_settings.shortcuts.saved"));
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/25 backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.shortcuts.title")}
          className="fixed start-1/2 top-1/2 z-[60] flex max-h-[min(520px,calc(100%-2rem))] w-[min(560px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--mw-gray-6)] px-4">
            <span className="text-[16px] font-medium text-[var(--mw-gray-1)]">{t("mw_settings.shortcuts.title")}</span>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.common.close")}
              className="flex size-8 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
            >
              <X size={18} />
            </DialogPrimitive.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <div className="flex flex-col gap-3">
              <ShortcutRow name={t("mw_settings.shortcuts.new_task")} hint={t("mw_settings.shortcuts.new_task_hint")}>
                <ComboRecorder value={newTask} onChange={setNewTask} />
              </ShortcutRow>
              <ShortcutRow name={t("mw_settings.shortcuts.send_message")} hint={t("mw_settings.shortcuts.send_message_hint")}>
                <SendShortcutToggle value={sendShortcut} onChange={setSendShortcut} />
              </ShortcutRow>
            </div>
          </div>

          <footer className="flex shrink-0 justify-end gap-3 border-t border-[var(--mw-gray-6)] px-4 py-3">
            <MwButton variant="secondary" size="sm" onClick={() => props.onOpenChange(false)}>
              {t("mw_settings.common.cancel")}
            </MwButton>
            <MwButton variant="primary" size="sm" onClick={save}>
              {t("mw_settings.common.save")}
            </MwButton>
          </footer>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

function ShortcutRow(props: { name: string; hint: string; children: React.ReactNode }) {
  return (
    // 与设置卡 / 欢迎语行同色（深色 card-surface = #3a3b3f），不用冷蓝 gray-9。
    <div className="flex items-center justify-between gap-4 rounded-[8px] bg-[var(--mw-settings-card-surface)] px-3 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[14px] font-medium text-[var(--mw-gray-1)]">{props.name}</span>
        <span className="text-[12px] leading-5 text-[var(--mw-gray-3)]">{props.hint}</span>
      </div>
      <div className="shrink-0">{props.children}</div>
    </div>
  );
}

/** 组合键录制:聚焦后按下任意「修饰键 + 主键」即记录。 */
function ComboRecorder(props: { value: string; onChange: (next: string) => void }) {
  const [recording, setRecording] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);

  return (
    <button
      ref={ref}
      type="button"
      aria-label={t("mw_settings.shortcuts.new_task_aria")}
      onFocus={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        const combo = eventToCombo(e.nativeEvent);
        if (!combo) return; // 纯修饰键，继续等待主键
        e.preventDefault();
        props.onChange(combo);
        setRecording(false);
        ref.current?.blur();
      }}
      className={cn(
        "min-w-[120px] rounded-[6px] border px-3 py-1.5 text-center font-mono text-[13px] outline-none transition-colors",
        recording
          ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]"
          : "border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-1)] hover:border-[var(--mw-brand)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-active)] dark:hover:border-[var(--mw-brand)]",
      )}
    >
      {recording ? t("mw_settings.shortcuts.recording") : formatCombo(props.value)}
    </button>
  );
}

/** 发送消息:Enter / mod+Enter 二选一。 */
function SendShortcutToggle(props: {
  value: SendMessageShortcut;
  onChange: (next: SendMessageShortcut) => void;
}) {
  const options: Array<{ value: SendMessageShortcut; label: string }> = [
    { value: "enter", label: "Enter" },
    { value: "mod-enter", label: formatCombo("mod+enter") },
  ];
  return (
    <div className="inline-flex items-center rounded-[6px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-0.5 dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-active)]">
      {options.map((option) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => props.onChange(option.value)}
            className={cn(
              "h-7 rounded-[4px] px-3 font-mono text-[13px] transition-colors",
              active
                ? "bg-[var(--mw-brand)] font-medium text-white"
                : "text-[var(--mw-gray-2)] hover:text-[var(--mw-gray-1)] dark:text-[var(--mw-welcome-subtitle)]",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
