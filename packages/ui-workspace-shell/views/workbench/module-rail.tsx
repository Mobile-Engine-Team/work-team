import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Bell,
  ChevronRight,
  LayoutGrid,
  Settings,
  UserRound,
  UserRoundCog,
  Users,
} from "lucide-react";
import { teamApi, useTeam } from "../team/client";
import { useNotificationItems } from "../team/notification-center";
import { rememberTeamRoute } from "./team-route";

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
}: {
  view: string;
  account: ModuleRailAccount;
}) {
  const { workspace, user } = useTeam();
  const navigate = useNavigate();
  const spaces = useQuery({
    queryKey: ["team", "workspaces"],
    queryFn: () => teamApi.listWorkspaces(),
  });
  const notices = useNotificationItems();
  const unread = notices.data?.filter((item) => !item.read).length ?? 0;

  useEffect(() => {
    if (workspace.kind !== "personal") writeLastTeam(user.id, workspace.slug);
  }, [workspace.kind, workspace.slug, user.id]);

  const personal = spaces.data?.find((space) => space.kind === "personal");
  const teams = (spaces.data || []).filter((space) => space.kind !== "personal");
  const lastTeamSlug = readLastTeam(user.id);
  const teamTarget =
    teams.find((space) => space.slug === lastTeamSlug) ||
    teams.find((space) => space.id === workspace.id) ||
    teams[0];

  const active: ModuleId =
    view === "inbox"
      ? "inbox"
      : view === "agents" || view === "runtime" || view === "files"
        ? "library"
        : workspace.kind === "personal"
          ? "personal"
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
      Icon: UserRound,
      onClick: () => {
        if (!personal) return;
        open(`/team/${personal.slug}`);
      },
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
      label: "收件箱",
      Icon: Bell,
      badge: unread,
      onClick: () => open(`/team/${workspace.slug}?view=inbox`),
    },
    {
      id: "library",
      label: "能力库",
      Icon: LayoutGrid,
      onClick: () => open(`/team/${workspace.slug}?view=agents`),
    },
  ];

  return (
    <nav className="mw-module-rail" aria-label="产品分区">
      <div className="mw-module-rail-brand" aria-hidden="true">
        <span>W</span>
      </div>
      <div className="mw-module-rail-list">
        {modules.map(({ id, label, Icon, badge, onClick }) => (
          <button
            key={id}
            type="button"
            className="mw-module-rail-item"
            aria-current={active === id ? "page" : undefined}
            title={label}
            aria-label={badge ? `${label}，${badge} 条未读` : label}
            disabled={
              (id === "personal" && !personal) || (id === "team" && !teamTarget)
            }
            onClick={onClick}
          >
            <span className="mw-module-rail-icon">
              <Icon size={20} strokeWidth={1.75} />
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
