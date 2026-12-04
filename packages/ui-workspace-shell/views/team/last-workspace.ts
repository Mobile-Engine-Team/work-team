const prefix = "mobilework.lastWorkspaceSlug:";

function storageKey(userId: string) {
  return prefix + userId;
}

export function readLastWorkspaceSlug(userId: string | undefined) {
  if (!userId) return "";
  try {
    return localStorage.getItem(storageKey(userId)) || "";
  } catch {
    try {
      return sessionStorage.getItem(storageKey(userId)) || "";
    } catch {
      return "";
    }
  }
}

export function writeLastWorkspaceSlug(userId: string | undefined, slug: string) {
  if (!userId || !slug) return;
  try {
    localStorage.setItem(storageKey(userId), slug);
    sessionStorage.removeItem(storageKey(userId));
  } catch {
    try {
      sessionStorage.setItem(storageKey(userId), slug);
    } catch {
      /* ignore */
    }
  }
}

export function clearLastWorkspaceSlug(userId: string | undefined) {
  if (!userId) return;
  try {
    localStorage.removeItem(storageKey(userId));
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.removeItem(storageKey(userId));
  } catch {
    /* ignore */
  }
}
