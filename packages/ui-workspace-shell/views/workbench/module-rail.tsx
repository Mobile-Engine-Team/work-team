import {useActionInbox} from "../team/action-inbox";
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Briefcase,
  ChevronRight,
  Inbox,
  Layers,
  Settings,
  UserRound,
  UserRoundCog,
  Users,
} from "lucide-react";
import { teamApi, useTeamSession } from "../team/client";
import { rememberTeamRoute } from "./team-route";
import { readLastWorkspaceSlug } from "../team/last-workspace";
import type { Workspace } from "@multica/core/types";
import brandMark from "../../../../desktop/renderer/assets/welcome-brand-mark.svg?inline";

const LAST_TEAM_KEY = "mobilework.lastTeamWorkspaceSlug:";

function readLastTeam(userId: string) {
  try {
    return localStorage.getItem(LAST_TEAM_KEY + userId) || "";
  } catch {
    return "";
  }
}

function writeLastTeam(userId: string, slug: string) {
  try {
    localStorage.setItem(LAST_TEAM_KEY + userId, slug);
  } catch {
    /* ignore */
  }
}

function pickTeam(
  spaces: Workspace[] | undefined,
  teamSlug: string,
  workspaceSlug: string,
  workspaceKind: string | undefined,
  userId: string,
) {
  const teams = (spaces || []).filter((space) => space.kind !== "personal");
  const lastTeamSlug = readLastTeam(userId) || readLastWorkspaceSlug(userId);
  return (
    teams.find((space) => space.slug === teamSlug) ||
    teams.find((space) => space.slug === lastTeamSlug) ||
    teams.find((space) => space.slug === workspaceSlug && workspaceKind !== "personal") ||
    teams[0]
  );
}

type ModuleId = "personal" | "team" | "inbox" | "library";

export type ModuleRailAccount = {
  label: string;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  popupRef: RefObject<HTMLElement | null>;
  entryRef: RefObject<HTMLButtonElement | null>;
  onSwitch: () => void;
  onSettings: () => void;
  onHelp: () => void;
};

export function ModuleRail({
  view,
  account,
  mode,
  teamSlug = "",
  workspaceKind,
  workspaceSlug = "",
  userId = "",
}: {
  view: string;
  account: ModuleRailAccount;
  mode?: "personal" | "team";
  teamSlug?: string;
  workspaceKind?: string;
  workspaceSlug?: string;
  userId?: string;
}) {
  const session = useTeamSession();
  const uid = userId || session.user.data?.id || "";
  const navigate = useNavigate();
  const spaces = useQuery({
    queryKey: ["team", "workspaces"],
    queryFn: () => teamApi.listWorkspaces(),
    enabled: !!uid,
    refetchInterval: 5000,
  });

  useEffect(() => {
    if (workspaceKind && workspaceKind !== "personal" && workspaceSlug && uid) {
      writeLastTeam(uid, workspaceSlug);
    }
  }, [workspaceKind, workspaceSlug, uid]);

  const teamTarget = pickTeam(spaces.data, teamSlug, workspaceSlug, workspaceKind, uid);
  const teamBase = teamTarget?.slug || (workspaceKind !== "personal" ? workspaceSlug : "") || "";

  const resourceBase = teamBase || spaces.data?.find(space => space.kind === "personal")?.slug || "";

  const inbox = useActionInbox(uid, spaces.data || []);
  const unread = inbox.reduce((total,query)=>total+(query.isError ? 0 : query.data?.length || 0),0);

  const active: ModuleId =
    mode === "personal" || view === "personal"
      ? "personal"
      : view === "inbox"
        ? "inbox"
        : view === "library"
          ? "library"
          : "team";

  const open = (path: string) => {
    rememberTeamRoute(path);
    navigate(path);
  };

  const modules: {
    id: ModuleId;
    label: string;
    Icon: typeof UserRound;
    badge?: number;
    onClick: () => void;
  }[] = [
    {
      id: "personal",
      label: "个人办公",
      Icon: Briefcase,
      onClick: () => open("/personal"),
    },
    {
      id: "team",
      label: "团队协作",
      Icon: Users,
      onClick: () => {
        if (!teamTarget) return;
        open(`/team/${teamTarget.slug}`);
      },
    },
    {
      id: "inbox",
      label: "待我处理",
      Icon: Inbox,
      badge: unread,
      onClick: () => {
        if (!teamBase) return;
        open(`/team/${teamBase}?view=inbox`);
      },
    },
    {
      id: "library",
      label: "能力库",
      Icon: Layers,
      onClick: () => {
        if (!resourceBase) return;
        // 先拆个人办公 BrowserView，再跳转；否则遮罩会盖住中间导航。
        void fetch("/api/workbench/desktop", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "team:personalHide", payload: {} }),
        })
          .catch(() => undefined)
          .finally(() => open(`/team/${resourceBase}?view=library&section=skills`));
      },
    },
  ];

  return (
    <nav className="mw-module-rail" aria-label="产品分区">
      <div className="mw-module-rail-brand" aria-hidden="true">
        <img src={brandMark} alt="" width={24} height={24}/>
      </div>
      <div className="mw-module-rail-list">
        {modules.map(({ id, label, Icon, badge, onClick }) => (
          <button
            key={id}
            type="button"
            className="mw-module-rail-item"
            aria-current={active === id ? "page" : undefined}
            title={label}
            aria-label={badge ? `${label}，${badge} 条待处理` : label}
            disabled={id === "library" ? !resourceBase : (id === "team" || id === "inbox") && !teamTarget}
            onClick={onClick}
          >
            <span className="mw-module-rail-icon">
              <Icon size={19} strokeWidth={1.75} />
              {!!badge && <b>{badge > 99 ? "99+" : badge}</b>}
            </span>
            <span className="mw-module-rail-label">{label}</span>
          </button>
        ))}
      </div>
      <footer className="mw-module-rail-account" ref={account.popupRef}>
        <button
          ref={account.entryRef}
          type="button"
          title={account.label}
          aria-label={"账户菜单，" + account.label}
          aria-expanded={account.open}
          onClick={() => account.setOpen(!account.open)}
        >
          <i>{account.label.slice(0, 1)}</i>
          <span className="mw-module-rail-account-label" aria-hidden="true">{account.label}</span>
        </button>
        {account.open && (
          <div className="mw-account-menu">
            <div className="mw-account-user">
              <i aria-hidden="true">{account.label.slice(0, 1)}</i>
              <strong>{account.label}</strong>
            </div>
            <hr />
            <button type="button" onClick={account.onSwitch}>
              切换当前用户
              <UserRoundCog size={15} />
            </button>
            <button type="button" onClick={account.onSettings}>
              设置
              <Settings size={15} />
            </button>
            <button type="button" onClick={account.onHelp}>
              帮助与反馈
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </footer>
    </nav>
  );
}
