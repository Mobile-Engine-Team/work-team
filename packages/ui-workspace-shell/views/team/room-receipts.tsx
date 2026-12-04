import {useEffect, useLayoutEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {useQuery} from "@tanstack/react-query";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam} from "./client";

function avatarTone(name: string) {
  return Array.from(name).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
}

const personSchema = z.object({user_id: z.string(), name: z.string()});
const receiptsSchema = z.object({
  read: z.array(personSchema),
  unread: z.array(personSchema),
});

function label(direct: boolean, read: number, total: number) {
  if (total <= 0) return "";
  if (direct) return read > 0 ? "已读" : "未读";
  if (read >= total) return "全部已读";
  if (read <= 0) return "未读";
  return read + "人已读";
}

export function MessageReceipts({
  roomId,
  messageId,
  direct,
  readCount = 0,
  recipientCount = 0,
}: {
  roomId: string;
  messageId: string;
  direct: boolean;
  readCount?: number;
  recipientCount?: number;
}) {
  const {workspace, user} = useTeam();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"read" | "unread">("read");
  const [pos, setPos] = useState<{top: number; left: number} | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const text = label(direct, readCount, recipientCount);
  const detail = useQuery({
    queryKey: ["team", workspace.id, "rooms", user.id, roomId, "receipts", messageId],
    queryFn: () =>
      request(
        workspace.id,
        "/rooms/" + roomId + "/messages/" + messageId + "/receipts",
        receiptsSchema,
      ),
    enabled: open,
    staleTime: 1500,
    refetchInterval: open ? 2500 : false,
  });
  useLayoutEffect(() => {
    if (!open || !trigger.current) {
      setPos(null);
      return;
    }
    const place = () => {
      const box = trigger.current!.getBoundingClientRect();
      const width = Math.min(260, window.innerWidth - 16);
      const height = Math.min(320, window.innerHeight * 0.5);
      let left = box.right - width;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      let top = box.top - height - 8;
      if (top < 8) top = Math.min(box.bottom + 8, window.innerHeight - height - 8);
      setPos({top, left});
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const node = e.target;
      if (!(node instanceof Node)) return;
      if (trigger.current?.contains(node) || panel.current?.contains(node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(() => {
    if (!open || !detail.data) return;
    if (tab === "read" && !detail.data.read.length && detail.data.unread.length) setTab("unread");
    if (tab === "unread" && !detail.data.unread.length && detail.data.read.length) setTab("read");
  }, [open, detail.data, tab]);
  if (!text) return null;
  const rows = tab === "read" ? detail.data?.read || [] : detail.data?.unread || [];
  return (
    <div className="room-receipts">
      <button
        ref={trigger}
        type="button"
        className={"room-receipts-trigger" + (readCount > 0 ? " is-read" : "")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      >
        {text}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            className="room-receipts-panel"
            role="dialog"
            aria-label="消息阅读状态"
            style={{top: pos.top, left: pos.left}}
          >
            <nav aria-label="阅读状态分类">
              <button type="button" aria-pressed={tab === "read"} onClick={() => setTab("read")}>
                已读 {detail.data ? detail.data.read.length : readCount}
              </button>
              <button type="button" aria-pressed={tab === "unread"} onClick={() => setTab("unread")}>
                未读 {detail.data ? detail.data.unread.length : Math.max(0, recipientCount - readCount)}
              </button>
            </nav>
            <div className="room-receipts-list">
              {detail.isPending && <p>正在加载…</p>}
              {detail.isError && <p>暂时无法加载阅读状态</p>}
              {!detail.isPending &&
                !detail.isError &&
                rows.map((person) => (
                  <div key={person.user_id}>
                    <i className="room-avatar" data-tone={avatarTone(person.name)}>
                      {person.name.slice(0, 1)}
                    </i>
                    <span>{person.name}</span>
                  </div>
                ))}
              {!detail.isPending && !detail.isError && !rows.length && (
                <p>{tab === "read" ? "还没有人读过" : "所有人都已读"}</p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
