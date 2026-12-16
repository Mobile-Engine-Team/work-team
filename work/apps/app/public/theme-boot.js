/**
 * 主题首屏初始化（从 index.html / overlay.html 的内联脚本外置而来）。
 *
 * 必须在首屏渲染前同步执行：读 localStorage 的主题偏好并写到根元素上，避免深色模式
 * 首屏白闪。外置是为了让壳文档可以启用 `script-src 'self'` 的 CSP（内联脚本会被拦）；
 * 行为与原先的内联实现完全一致，失败时回落浅色。
 */
(function () {
  try {
    var mode = localStorage.getItem("openwork.themePref") || "system";
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var resolved = mode === "dark" || (mode === "system" && prefersDark) ? "dark" : "light";
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  } catch (e) {
    document.documentElement.dataset.theme = "light";
    document.documentElement.style.colorScheme = "light";
  }
})();
