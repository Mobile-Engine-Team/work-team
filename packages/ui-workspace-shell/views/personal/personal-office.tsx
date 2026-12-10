import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ModuleRail, type ModuleRailAccount } from "../workbench/module-rail";
import { TeamQueryProvider, teamApi, useTeamSession, text } from "../team/client";
import { Action, Empty, Failure, Modal } from "../team/ui";
import { LoginShell } from "../auth/login-shell";
import { PasswordLoginForm } from "../auth/password-login-form";
import { rememberTeamRoute } from "../workbench/team-route";
import { readLastWorkspaceSlug } from "../team/last-workspace";
import "./personal-office.css";

const RAIL_WIDTH = 64;

async function personalDesktop(action: string, payload: Record<string, unknown> = {}) {
  const response = await fetch("/api/workbench/desktop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, payload }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result?.ok === false) {
    throw new Error(typeof result?.error === "string" ? result.error : text("failed"));
  }
  return result as { ok: true; url?: string; mode?: string };
}

function PersonalOfficeBody() {
  const session = useTeamSession();
  const navigate = useNavigate();
  const surfaceRef = useRef<HTMLElement>(null);
  const accountEntry = useRef<HTMLButtonElement>(null);
  const accountPopup = useRef<HTMLElement>(null);
  const [accountMenu, setAccountMenu] = useState(false);
  const [switchAccount, setSwitchAccount] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [iframeUrl, setIframeUrl] = useState("");
  const [embedMode, setEmbedMode] = useState<"browser-view" | "iframe" | "">("");

  const spaces = useQuery({
    queryKey: ["team", "workspaces"],
    queryFn: () => teamApi.listWorkspaces(),
    enabled: !!session.user.data,
  });

  const teams = (spaces.data || []).filter((space) => space.kind !== "personal");
  const lastTeam =
    teams.find((space) => space.slug === readLastWorkspaceSlug(session.user.data?.id || "")) ||
    teams[0];

  useEffect(() => {
    if (!accountMenu) return;
    const dismiss = (event: PointerEvent) => {
      if (!accountPopup.current?.contains(event.target as Node)) setAccountMenu(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAccountMenu(false);
        accountEntry.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", keyboard);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", keyboard);
    };
  }, [accountMenu]);

  useEffect(() => {
    if (!session.signedIn || !session.user.data) return;
    let cancelled = false;
    const owner = crypto.randomUUID();
    const readBounds = () => {
      const node = surfaceRef.current;
      const caption =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--mw-window-caption-height"),
        ) || 0;
      // Prefer live surface left edge; always pin y/height to the window so a
      // mid-layout getBoundingClientRect cannot park BrowserView at ~50% y.
      const left = node ? Math.round(node.getBoundingClientRect().left) : RAIL_WIDTH;
      const top = Math.max(0, Math.round(caption));
      return {
        x: Math.max(0, left),
        y: top,
        width: Math.max(1, Math.round(window.innerWidth - left)),
        height: Math.max(1, Math.round(window.innerHeight - top)),
        railWidth: RAIL_WIDTH,
      };
    };
    const pushBounds = () => {
      const bounds = readBounds();
      void personalDesktop("team:personalBounds", { owner, bounds }).catch(() => undefined);
      return bounds;
    };
    const attach = async () => {
      try {
        setError(null);
        const bounds = readBounds();
        const result = await personalDesktop("team:personalShow", {
          owner,
          bounds,
          path: "/session",
          chrome: "personal",
        });
        // show 可能在卸载后才返回：立刻再 hide，避免盖住资源。
        if (cancelled) {
          void personalDesktop("team:personalHide", { owner }).catch(() => undefined);
          return;
        }
        setEmbedMode(result.mode === "iframe" ? "iframe" : "browser-view");
        if (result.mode === "iframe" && result.url) setIframeUrl(result.url);
        // Layout may settle after first paint / font load — re-pin bounds.
        requestAnimationFrame(() => {
          if (!cancelled) pushBounds();
        });
        window.setTimeout(() => {
          if (!cancelled) pushBounds();
        }, 120);
        window.setTimeout(() => {
          if (!cancelled) pushBounds();
        }, 360);
      } catch (err) {
        if (cancelled) {
          void personalDesktop("team:personalHide", { owner }).catch(() => undefined);
          return;
        }
        setError(err);
      }
    };
    void attach();
    const onResize = () => {
      pushBounds();
    };
    window.addEventListener("resize", onResize);
    const observer =
      typeof ResizeObserver !== "undefined" && surfaceRef.current
        ? new ResizeObserver(() => {
            if (!cancelled) pushBounds();
          })
        : null;
    if (observer && surfaceRef.current) observer.observe(surfaceRef.current);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      void personalDesktop("team:personalHide", { owner }).catch(() => undefined);
    };
  }, [session.signedIn, session.user.data?.id]);

  if (!session.signedIn) {
    return (
      <LoginShell>
        <PasswordLoginForm
          loginWithPassword={async (mode, username, password) => {
            const result = await session.login(mode, username, password);
            if (result.ok) navigate("/personal", { replace: true });
            return result;
          }}
        />
      </LoginShell>
    );
  }

  if (!session.user.data) {
    return (
      <div className="team-root personal-office-root">
        <Failure error={session.user.error} retry={() => void session.user.refetch()} />
        <Empty>{text("loading")}</Empty>
        <Action onClick={() => void session.logout().then(() => navigate("/team"))}>
          {text("logout")}
        </Action>
      </div>
    );
  }

  const selfLabel = session.user.data.name || session.user.data.email || "我";
  const account: ModuleRailAccount = {
    label: selfLabel,
    open: accountMenu,
    setOpen: setAccountMenu as Dispatch<SetStateAction<boolean>>,
    popupRef: accountPopup,
    entryRef: accountEntry,
    onSwitch: () => {
      setSwitchAccount(true);
      setAccountMenu(false);
    },
    onSettings: () => setAccountMenu(false),
    onHelp: () => setAccountMenu(false),
  };

  return (
    <div className="team-root personal-office-root" data-personal-office="1">
      {switchAccount && (
        <Modal title="切换当前用户" onClose={() => setSwitchAccount(false)}>
          <p>当前登录为 {selfLabel}。切换后，请用另一个账号重新登录。</p>
          <div className="team-actions">
            <Action onClick={() => setSwitchAccount(false)}>取消</Action>
            <Action
              primary
              onClick={() => {
                void session.logout().then(() => navigate("/team"));
              }}
            >
              退出并切换
            </Action>
          </div>
        </Modal>
      )}
      <ModuleRail
        view="personal"
        mode="personal"
        teamSlug={lastTeam?.slug || ""}
        userId={session.user.data.id}
        account={account}
      />
      <section ref={surfaceRef} className="personal-office-surface" aria-label="个人办公">
        {error ? (
          <div className="personal-office-fallback">
            <Failure error={error} retry={() => window.location.reload()} />
            <p>个人办公需要本机 MobileWork 运行时。请确认桌面客户端已启动完整能力。</p>
            {lastTeam && (
              <Action
                primary
                onClick={() => {
                  rememberTeamRoute(`/team/${lastTeam.slug}`);
                  navigate(`/team/${lastTeam.slug}`);
                }}
              >
                返回团队协作
              </Action>
            )}
          </div>
        ) : embedMode === "iframe" && iframeUrl ? (
          <iframe
            className="personal-office-frame"
            title="个人办公"
            src={iframeUrl}
            allow="clipboard-read; clipboard-write; fullscreen"
          />
        ) : embedMode === "browser-view" ? (
          <div className="personal-office-loading" aria-hidden="true" />
        ) : (
          <div className="personal-office-loading" aria-live="polite">
            <Empty>正在打开个人办公…</Empty>
          </div>
        )}
      </section>
    </div>
  );
}

export default function PersonalOfficePage() {
  return (
    <TeamQueryProvider>
      <PersonalOfficeBody />
    </TeamQueryProvider>
  );
}
