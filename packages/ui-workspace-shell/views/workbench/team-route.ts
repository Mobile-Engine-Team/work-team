const KEY = "mobilework:last-team-route";

/** Remember the last in-app team hash path so a DSH /session drop can restore it. */
export function rememberTeamRoute(pathWithQuery: string) {
  try {
    if (!pathWithQuery.startsWith("/team")) return;
    sessionStorage.setItem(KEY, pathWithQuery);
  } catch {
    /* private mode / quota */
  }
}

export function takeRememberedTeamRoute() {
  try {
    const value = sessionStorage.getItem(KEY) || "";
    if (!value.startsWith("/team")) return "";
    return value;
  } catch {
    return "";
  }
}
