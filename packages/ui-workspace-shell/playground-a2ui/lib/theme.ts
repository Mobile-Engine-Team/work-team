/** Minimal theme hook for MapLibre canvas (playground used next-themes). */
export function useTheme() {
  if (typeof document === "undefined") return { resolvedTheme: "light" as const };
  const dark =
    document.documentElement.classList.contains("dark") ||
    document.documentElement.getAttribute("data-theme") === "dark";
  return { resolvedTheme: (dark ? "dark" : "light") as "dark" | "light" };
}
