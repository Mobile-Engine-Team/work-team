/** Workspace member identity used for labels across chat, tasks, and settings. */
export type MemberIdentity = {
  name?: string | null;
  email?: string | null;
  real_name?: string | null;
};

/** Primary label: optional real name, else username, else email. */
export function memberPrimary(m: MemberIdentity | null | undefined): string {
  const real = m?.real_name?.trim();
  if (real) return real;
  const name = m?.name?.trim();
  if (name) return name;
  return m?.email?.trim() || "";
}

/** Username shown as secondary when a real name is set. */
export function memberSecondary(m: MemberIdentity | null | undefined): string {
  const real = m?.real_name?.trim();
  const name = m?.name?.trim();
  if (real && name && real !== name) return name;
  return "";
}

/** Picker / option label: real name primary, username as auxiliary. */
export function memberOptionLabel(m: MemberIdentity | null | undefined): string {
  const primary = memberPrimary(m);
  const secondary = memberSecondary(m);
  if (primary && secondary) return `${primary} · ${secondary}`;
  return primary || m?.email?.trim() || "";
}

/** Search haystack across real name, username, and email. */
export function memberSearchText(m: MemberIdentity | null | undefined): string {
  return [m?.real_name, m?.name, m?.email]
    .map((v) => v?.trim())
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}
