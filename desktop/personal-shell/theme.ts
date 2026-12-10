export type ThemeMode = "light" | "dark" | "system";
export type ResolvedThemeMode = "light" | "dark";

const listeners = new Set<() => void>();
export function bootstrapTheme() {
  if (typeof document === "undefined") return;
  document.documentElement.classList.remove("dark");
  document.documentElement.dataset.theme = "light";
  document.documentElement.dataset.mwTheme = "light";
  document.documentElement.style.colorScheme = "light";
  try { localStorage.setItem("openwork.react.settings.theme-mode", "light"); } catch {}
}
export const getInitialThemeMode = (): ThemeMode => "light";
export const getResolvedThemeMode = (): ResolvedThemeMode => "light";
export function subscribeToTheme(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setThemeMode(_mode: ThemeMode) {
  bootstrapTheme();
  for (const listener of listeners) listener();
}
