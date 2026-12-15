import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import {
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {configStore} from "@multica/core/config";
import { ApiClient, setApiInstance } from "@multica/core/api";
import { setCurrentWorkspace } from "@multica/core/platform/workspace-storage";
import type { Workspace, User } from "@multica/core/types";
import { passwordSignIn, passwordSignOut } from "./password-auth";
import { stopTeamDaemon } from "./desktop";
import { createTeamQueryClient, resumeTeamQueries, subscribeTeamResume } from "./connection-recovery";
import { teamFetch } from "./request-transport";
import { invoke } from "@team-workbench/multica-host/client-api";
import { currentLocale, t } from "@/i18n";
import { experienceCopy } from "./experience-copy";
import { writeLastWorkspaceSlug } from "./last-workspace";

export const text = (key: string) => {
  const locale = currentLocale();
  return experienceCopy[key]?.[locale === "zh" ? "zh" : "en"] ?? t(`team.${key}`, locale);
};
export const teamServer = location.origin;
const tokenKey = "workbench.session.account";
function readAccountMarker() {
  try {
    return localStorage.getItem(tokenKey) || sessionStorage.getItem(tokenKey);
  } catch {
    return sessionStorage.getItem(tokenKey);
  }
}
function writeAccountMarker(value: string) {
  try {
    localStorage.setItem(tokenKey, value);
    sessionStorage.removeItem(tokenKey);
  } catch {
    sessionStorage.setItem(tokenKey, value);
  }
}
function clearAccountMarker() {
  try { localStorage.removeItem(tokenKey); } catch { /* ignore */ }
  try { sessionStorage.removeItem(tokenKey); } catch { /* ignore */ }
}
export const teamToken = () => readAccountMarker();
class WorkbenchApiClient extends ApiClient {
  private async checkAgentCapabilities(data:{conversation_starters?:unknown}) {
    if (data.conversation_starters===undefined) return;
    const flags=await this.getConfig();
    configStore.getState().setAgentConversationStartersSupported(flags.agent_conversation_starters_supported);
  }
  override async createAgent(data: Parameters<ApiClient["createAgent"]>[0]) {
    await this.checkAgentCapabilities(data);
    return super.createAgent(data);
  }
  override async updateAgent(id:string,data: Parameters<ApiClient["updateAgent"]>[1]) {
    await this.checkAgentCapabilities(data);
    return super.updateAgent(id,data);
  }
  // Prefer workbench directory so optional real_name is available workspace-wide.
  override async listMembers(workspaceId: string): Promise<Awaited<ReturnType<ApiClient["listMembers"]>>> {
    const response = await teamFetch(`${teamServer}/api/workbench/members`, {
      headers: {
        "X-Workspace-ID": workspaceId,
        "Content-Type": "application/json",
      },
    });
    if (response.ok) return response.json();
    return super.listMembers(workspaceId);
  }
}
export const teamApi = new WorkbenchApiClient(teamServer, {
  fetchTransport: teamFetch,
  getToken: () => readAccountMarker(),
  onUnauthorized: () => {
    clearAccountMarker();
    window.dispatchEvent(new Event("team:expired"));
  },
});
// Native core queries must use the same server, token and workspace as MW.
setApiInstance(teamApi);
const TeamContext = createContext<{ workspace: Workspace; user: User } | null>(
  null,
);
export function useTeam() {
  const value = useContext(TeamContext);
  if (!value) throw new Error("Missing team context");
  return value;
}
export function TeamQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(createTeamQueryClient);
  useEffect(() => {
    let resuming = false;
    return subscribeTeamResume(() => {
      if (resuming) return;
      resuming = true;
      void resumeTeamQueries(client).finally(() => { resuming = false; });
    });
  }, [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
export function useTeamSession() {
  const client = useQueryClient();
  const [signedIn, setSignedIn] = useState(() => !!readAccountMarker());
  useEffect(() => {
    const expired = () => {
      clearAccountMarker();
      setSignedIn(false);
      client.clear();
    };
    const changed = () => {
      void client.invalidateQueries({ queryKey: ["team"] });
    };
    window.addEventListener("team:expired", expired);
    window.addEventListener("team:workspaces-changed", changed);
    return () => {
      window.removeEventListener("team:expired", expired);
      window.removeEventListener("team:workspaces-changed", changed);
    };
  }, [client]);
  // Host keeps the JWT in an HttpOnly cookie; restore the UI marker after relaunch.
  useEffect(() => {
    if (signedIn) return;
    let cancelled = false;
    void invoke("session.current")
      .then((payload: { user?: { id?: string } }) => {
        if (cancelled || !payload?.user?.id) return;
        writeAccountMarker(payload.user.id + "/" + crypto.randomUUID());
        client.clear();
        setSignedIn(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [signedIn, client]);
  const user = useQuery({
    queryKey: ["team", "me"],
    queryFn: () => teamApi.getMe(),
    enabled: signedIn,
  });
  return {
    user,
    signedIn,
    login: async (mode:"login"|"register", username:string, password:string) => {
      const response=await passwordSignIn(mode,username,password);
      if(response.ok && response.token){
        writeAccountMarker(response.token);
        try { localStorage.setItem("mobilework.demoPasswordAuth","1"); } catch { sessionStorage.setItem("mobilework.demoPasswordAuth","1"); }
        client.clear();
        setSignedIn(true);
      }
      return {ok:response.ok,error:response.error};
    },
    logout: async () => {
      await stopTeamDaemon();
      await passwordSignOut();
      const demo = (() => {
        try { return localStorage.getItem("mobilework.demoPasswordAuth") === "1" || sessionStorage.getItem("mobilework.demoPasswordAuth") === "1"; }
        catch { return sessionStorage.getItem("mobilework.demoPasswordAuth") === "1"; }
      })();
      clearAccountMarker();
      try { localStorage.removeItem("mobilework.demoPasswordAuth"); } catch { /* ignore */ }
      try { sessionStorage.removeItem("mobilework.demoPasswordAuth"); } catch { /* ignore */ }
      setSignedIn(false);
      client.clear();
      if (demo) window.dispatchEvent(new Event("demo:logout"));
    },
  };
}
export function TeamScope({
  workspace,
  user,
  children,
}: {
  workspace: Workspace;
  user: User;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState(0);
  useEffect(() => subscribeTeamResume(() => setConnection((value) => value + 1)), []);
  useLayoutEffect(() => {
    setCurrentWorkspace(workspace.slug, workspace.id);
    writeLastWorkspaceSlug(user.id, workspace.slug);
    setReady(true);
    return () => {
      setCurrentWorkspace(null, null);
    };
  }, [workspace.id, workspace.slug, user.id]);
  useEffect(() => {
    const events = new EventSource("/api/workbench/events?workspace=" + encodeURIComponent(workspace.slug));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const refresh = (keys: string[]) => {
      keys.forEach((key) => pending.add(key));
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const keys = new Set(pending);
        pending.clear();
        void client.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "team" &&
            query.queryKey[1] === workspace.id &&
            keys.has(String(query.queryKey[2])),
        });
      }, 200);
    };
    events.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (typeof message.type !== "string") return;
      const kind = message.type.split(":")[0];
      refresh(["workbench","navigation"]);
      if (kind === "member") {
        client.removeQueries({ queryKey: ["team", workspace.id, "workbench"] });
        void client.invalidateQueries({ queryKey: ["team", "workspaces"] });
      }
      if (kind === "task")
        refresh([
          "runs",
          "taskSnapshot",
          "runMessages",
          "squadStatus",
          "timeline",
          "issue",
          "issues",
          "blueprint",
        ]);
      else if (
        kind === "comment" ||
        kind === "activity" ||
        kind === "issue_attachments"
      )
        refresh(["timeline", "issue-comments", "attachments", "issue", "issues", "projectMessages"]);
      else if (kind === "agent" || kind === "daemon")
        refresh(["agents", "runtimes", "daemon", "taskSnapshot", "runs", "squadStatus"]);
      else if (kind === "squad" || kind === "squad_member")
        refresh(["squads", "squad", "squadMembers", "squadStatus", "timeline"]);
      else if (kind === "project") refresh(["projects", "project", "blueprint", "topics", "projectMessages", "issues", "issue", "inbox"]);
      else if (kind === "inbox") refresh(["inbox"]);
      else if (kind === "member") refresh(["members"]);
      else if (kind === "subscriber") refresh(["subscribers"]);
      else if (kind.startsWith("issue"))
        refresh(["issue", "issues", "statuses", "trigger", "topics", "blueprint"]);
    };
    events.onopen = () => {
      void client.invalidateQueries({ queryKey: ["team"] });
    };
    return () => {
      if (timer) clearTimeout(timer);
      events.close();
    };
  }, [workspace.id, workspace.slug, client, connection]);
  return ready ? (
    <TeamContext.Provider value={{ workspace, user }}>
      {children}
    </TeamContext.Provider>
  ) : null;
}
export function useTeamQuery<T>(
  key: readonly unknown[],
  queryFn: () => Promise<T>,
  enabled = true,
) {
  const { workspace } = useTeam();
  return useQuery({
    queryKey: ["team", workspace.id, ...key],
    queryFn,
    enabled,
  });
}
export function useTeamAction<T = void, R = unknown>(
  action: (data: T) => Promise<R>,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: action,
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["team"] }); },
  });
}
