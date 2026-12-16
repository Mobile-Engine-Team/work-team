/** @jsxImportSource react */
// 挂一次就够的全局同步器：拉一次组件状态 + 订阅主进程进度推送。
// 挂在 shell（app-root）里，任何页面（含知识中心、会话预览）打开都能立刻看到同一次下发。

import { useEffect } from "react";

import { startDesktopComponentSync } from "./desktop-component-store";

export function DesktopComponentHost() {
  useEffect(() => startDesktopComponentSync(), []);
  return null;
}
