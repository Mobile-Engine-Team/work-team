import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  Check,
  CheckCheck,
  Inbox,
  Mail,
  RotateCcw,
} from "lucide-react";
import type { InboxItem, Workspace } from "@multica/core/types";
import { InboxItemListSchema } from "@multica/core/api/schemas";
import { parseWithFallback } from "@multica/core/api/schema";
import { teamApi, teamServer, text, useTeam, useTeamAction } from "./client";
import { teamFetch } from "./request-transport";
import {
  NOTICE_FILTERS,
  matchesNoticeFilter,
  noticeBadge,
  noticeEmptyHint,
  noticeRelativeTime,
  presentNotice,
  type NoticeFilter,
} from "./notice-model";
import { Failure } from "./ui";

type TeamScope = "all" | string;

async function fetchWorkspaceInbox(ws: Workspace, archived: boolean) {
  const path = archived ? "/api/inbox/archived" : "/api/inbox";
  const response = await teamFetch(`${teamServer}${path}`, {
    headers: {
      "X-Workspace-Slug": ws.slug,
      "X-Workspace-ID": ws.id,
      "Content-Type": "application/json",
    },
  });
  if (!response.ok) throw new Error(`inbox ${response.status}`);
  const items = parseWithFallback(
    await response.json(),
    InboxItemListSchema,
    [] as InboxItem[],
    { endpoint: `GET ${path}` },
  );
  return items.map((item) => ({
    ...item,
    workspace_id: item.workspace_id || ws.id,
  }));
}

async function inboxMutation(
  ws: Workspace,
  id: string,
  action: "read" | "unread" | "archive" | "unarchive",
) {
  const response = await teamFetch(
    `${teamServer}/api/inbox/${encodeURIComponent(id)}/${action}`,
    {
      method: "POST",
      headers: {
        "X-Workspace-Slug": ws.slug,
        "X-Workspace-ID": ws.id,
        "Content-Type": "application/json",
      },
    },
  );
  if (!response.ok) throw new Error(`inbox ${action} ${response.status}`);
  return response.json().catch(() => null);
}

async function markWorkspaceAllRead(ws: Workspace) {
  const response = await teamFetch(`${teamServer}/api/inbox/mark-all-read`, {
    method: "POST",
    headers: {
      "X-Workspace-Slug": ws.slug,
      "X-Workspace-ID": ws.id,
      "Content-Type": "application/json",
    },
  });
  if (!response.ok) throw new Error(`mark-all-read ${response.status}`);
}

function openTarget(item: InboxItem, slug: string) {
  const d = item.details || {};
  if (d.invitation_id && d.invitation_status === "pending")
    return `/team/${slug}?invitation=${encodeURIComponent(d.invitation_id)}`;
  if (d.invitation_id && d.invitation_status === "accepted")
    return `/team/${slug}?view=settings&members=1`;
  if (d.room_id)
    return (
      `/team/${slug}?` +
      new URLSearchParams({
        view: "rooms",
        room: d.room_id,
        ...(d.message_id ? { message: d.message_id } : {}),
      })
    );
  if (item.issue_id)
    return (
      `/team/${slug}/issue/${item.issue_id}` +
      (d.comment_id ? `?comment=${encodeURIComponent(d.comment_id)}` : "")
    );
  if (d.project_id)
    return (
      `/team/${slug}?` +
      new URLSearchParams({ view: "projects", project: d.project_id })
    );
  return `/team/${slug}?view=inbox`;
}

export function TeamInbox({
  onOpen,
}: {
  onOpen: (id: string, commentId?: string) => void;
}) {
  const { workspace, user } = useTeam();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [archived, setArchived] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [filter, setFilter] = useState<NoticeFilter>("important");
  const [teamScope, setTeamScope] = useState<TeamScope>("all");

  const spaces = useQuery({
    queryKey: ["team", "workspaces"],
    queryFn: () => teamApi.listWorkspaces(),
  });

  const teams = useMemo(
    () => (spaces.data || []).filter((space) => space.kind !== "personal"),
    [spaces.data],
  );
  const allSpaces = useMemo(() => spaces.data || [], [spaces.data]);
  const spaceById = useMemo(
    () => new Map(allSpaces.map((space) => [space.id, space])),
    [allSpaces],
  );

  const inboxQueryKey = [
    "team",
    "inbox-board",
    user.id,
    archived,
    allSpaces.map((space) => space.id).join(","),
  ] as const;

  const items = useQuery({
    queryKey: inboxQueryKey,
    enabled: allSpaces.length > 0,
    refetchInterval: 5000,
    queryFn: async () => {
      const batches = await Promise.all(
        allSpaces.map(async (space) => {
          try {
            return await fetchWorkspaceInbox(space, archived);
          } catch {
            return [] as InboxItem[];
          }
        }),
      );
      return batches
        .flat()
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
  });

  const action = useTeamAction(
    async ({
      id,
      mode,
      workspaceId,
    }: {
      id: string;
      mode: "read" | "unread" | "archive" | "restore";
      workspaceId: string;
    }) => {
      const target = spaceById.get(workspaceId);
      if (!target) throw new Error("workspace missing");
      const mapped =
        mode === "restore"
          ? "unarchive"
          : mode === "archive"
            ? "archive"
            : mode;
      await inboxMutation(target, id, mapped);
    },
  );

  const markAll = useTeamAction(async () => {
    const targets =
      teamScope === "all"
        ? allSpaces
        : allSpaces.filter((space) => space.id === teamScope);
    await Promise.all(targets.map((space) => markWorkspaceAllRead(space)));
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["team", "inbox-board"] });
    void queryClient.invalidateQueries({
      queryKey: ["team", workspace.id, "inbox"],
    });
  };

  const scoped = (items.data || []).filter(
    (item) => teamScope === "all" || item.workspace_id === teamScope,
  );
  const unread = scoped.filter((item) => !item.read);
  const pool = showAll ? scoped : unread;
  const rows = pool.filter((item) => {
    const view = presentNotice(item);
    return matchesNoticeFilter(view.kind, filter, String(item.type), view.priority);
  });
  const filterCount = (id: NoticeFilter) =>
    pool.filter((item) => {
      const view = presentNotice(item);
      return matchesNoticeFilter(view.kind, id, String(item.type), view.priority);
    }).length;
  const teamUnread = (id: string) =>
    (items.data || []).filter((item) => item.workspace_id === id && !item.read)
      .length;

  const go = (item: InboxItem) => {
    const target = spaceById.get(item.workspace_id) || workspace;
    if (!item.read)
      action.mutate(
        { id: item.id, mode: "read", workspaceId: item.workspace_id },
        { onSuccess: refresh },
      );
    if (item.issue_id && target.id === workspace.id) {
      onOpen(item.issue_id, item.details?.comment_id);
      return;
    }
    navigate(openTarget(item, target.slug));
  };

  const emptyHint = archived
    ? "暂无已归档消息"
    : noticeEmptyHint(filter, showAll);

  return (
    <section className="mw-inbox-page" aria-label="收件箱">
      <header className="mw-inbox-header">
        <div>
          <h1>{text("inbox")}</h1>
          <p>
            {unread.length
              ? `跨团队汇总 · ${unread.length} 条未读待处理`
              : "跨团队汇总 · 按分类查看全部协作消息"}
          </p>
        </div>
        <div className="mw-inbox-header-actions">
          <button
            type="button"
            className="mw-notice-read-all"
            disabled={!unread.length || markAll.isPending}
            onClick={() => markAll.mutate()}
          >
            <CheckCheck size={14} />
            全部已读
          </button>
          <button
            type="button"
            className={"mw-inbox-archive-toggle" + (archived ? " is-active" : "")}
            onClick={() => setArchived(!archived)}
          >
            {archived ? <RotateCcw size={14} /> : <Archive size={14} />}
            {text(archived ? "current" : "archived")}
          </button>
        </div>
      </header>

      <div className="mw-inbox-teams" role="tablist" aria-label="团队筛选">
        <button
          type="button"
          role="tab"
          aria-selected={teamScope === "all"}
          className={
            "mw-notice-filter" + (teamScope === "all" ? " is-active" : "")
          }
          onClick={() => setTeamScope("all")}
        >
          全部团队
          {(items.data || []).some((item) => !item.read) &&
            teamScope !== "all" && (
              <span>
                {noticeBadge(
                  (items.data || []).filter((item) => !item.read).length,
                )}
              </span>
            )}
        </button>
        {teams.map((space) => {
          const count = teamUnread(space.id);
          return (
            <button
              key={space.id}
              type="button"
              role="tab"
              aria-selected={teamScope === space.id}
              className={
                "mw-notice-filter" +
                (teamScope === space.id ? " is-active" : "")
              }
              onClick={() => setTeamScope(space.id)}
            >
              {space.name}
              {count > 0 && teamScope !== space.id && (
                <span>{noticeBadge(count)}</span>
              )}
            </button>
          );
        })}
        {allSpaces
          .filter((space) => space.kind === "personal")
          .map((space) => {
            const count = teamUnread(space.id);
            return (
              <button
                key={space.id}
                type="button"
                role="tab"
                aria-selected={teamScope === space.id}
                className={
                  "mw-notice-filter" +
                  (teamScope === space.id ? " is-active" : "")
                }
                onClick={() => setTeamScope(space.id)}
              >
                个人办公
                {count > 0 && teamScope !== space.id && (
                  <span>{noticeBadge(count)}</span>
                )}
              </button>
            );
          })}
      </div>

      <div className="mw-notice-tools mw-inbox-tools">
        <div role="tablist" aria-label="已读筛选">
          <button
            role="tab"
            aria-selected={!showAll}
            onClick={() => setShowAll(false)}
          >
            未读
            {unread.length > 0 && <span>{noticeBadge(unread.length)}</span>}
          </button>
          <button
            role="tab"
            aria-selected={showAll}
            onClick={() => setShowAll(true)}
          >
            全部
          </button>
        </div>
      </div>

      <div className="mw-notice-filters mw-inbox-filters" role="tablist" aria-label="消息分类">
        {NOTICE_FILTERS.map((entry) => {
          const count = filterCount(entry.id);
          return (
            <button
              key={entry.id}
              role="tab"
              aria-selected={filter === entry.id}
              className={
                "mw-notice-filter" + (filter === entry.id ? " is-active" : "")
              }
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
              {count > 0 && filter !== entry.id && (
                <span>{noticeBadge(count)}</span>
              )}
            </button>
          );
        })}
      </div>

      <Failure
        error={spaces.error || items.error || action.error || markAll.error}
        retry={() => {
          void spaces.refetch();
          void items.refetch();
        }}
      />

      <div className="mw-inbox-list mw-notice-list">
        {rows.map((item) => {
          const view = presentNotice(item);
          const team = spaceById.get(item.workspace_id);
          return (
            <article
              key={item.workspace_id + ":" + item.id}
              className={
                "mw-notice-item" +
                (!item.read ? " is-unread" : "") +
                (view.priority ? " is-priority" : "")
              }
            >
              <button
                type="button"
                className="mw-notice-open"
                onClick={() => go(item)}
              >
                <span className={"mw-notice-icon kind-" + view.kind}>
                  <view.Icon size={17} />
                </span>
                <div>
                  <div className="mw-notice-item-heading">
                    <strong>{view.title}</strong>
                    <time
                      dateTime={item.created_at}
                      title={new Date(item.created_at).toLocaleString("zh-CN")}
                    >
                      {noticeRelativeTime(item.created_at)}
                    </time>
                  </div>
                  {view.summary && <p>{view.summary}</p>}
                  <small>
                    {view.label}
                    {view.source && (
                      <>
                        <i />
                        <span>{view.source}</span>
                      </>
                    )}
                    {team && (
                      <>
                        <i />
                        <span>{team.name}</span>
                      </>
                    )}
                  </small>
                </div>
              </button>
              <div className="mw-inbox-item-actions">
                <button
                  type="button"
                  title={text(item.read ? "markUnread" : "markRead")}
                  aria-label={text(item.read ? "markUnread" : "markRead")}
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate(
                      {
                        id: item.id,
                        mode: item.read ? "unread" : "read",
                        workspaceId: item.workspace_id,
                      },
                      { onSuccess: refresh },
                    )
                  }
                >
                  {item.read ? <Mail size={14} /> : <Check size={14} />}
                </button>
                <button
                  type="button"
                  title={text(archived ? "restore" : "archive")}
                  aria-label={text(archived ? "restore" : "archive")}
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate(
                      {
                        id: item.id,
                        mode: archived ? "restore" : "archive",
                        workspaceId: item.workspace_id,
                      },
                      { onSuccess: refresh },
                    )
                  }
                >
                  {archived ? <RotateCcw size={14} /> : <Archive size={14} />}
                </button>
              </div>
            </article>
          );
        })}
        {(items.isPending || spaces.isPending) && (
          <p className="mw-notice-empty" role="status">
            正在读取收件箱…
          </p>
        )}
        {items.data && !rows.length && (
          <div className="mw-notice-empty">
            <span>
              {showAll || archived ? (
                <Inbox size={25} />
              ) : (
                <CheckCheck size={25} />
              )}
            </span>
            <h3>{emptyHint}</h3>
            <p>
              {teamScope === "all"
                ? "可切换团队或分类，查看其他来源的消息。"
                : "当前团队在此分类下暂无内容，可切换到全部团队查看。"}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
