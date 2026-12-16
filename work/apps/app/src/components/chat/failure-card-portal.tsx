/** @jsxImportSource react */
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 当前轮异常卡的挂载点：会话页在输入框上方预留一个槽位，MessageList 只把
 * 「最后一条助手消息所在的组」包在 Provider 里；历史轮次拿到的仍是 null，
 * 卡片继续留在消息流原位。
 */
export const FailureCardPortalContext = createContext<HTMLElement | null>(null);

export function FailureCardPortalProvider({
  target,
  children,
}: {
  target: HTMLElement | null;
  children: ReactNode;
}) {
  return (
    <FailureCardPortalContext.Provider value={target}>{children}</FailureCardPortalContext.Provider>
  );
}

/** 有挂载点就把卡片送到输入框上方；没有则原样渲染在消息流里。 */
export function FailureCardPortal({ children }: { children: ReactNode }) {
  const target = useContext(FailureCardPortalContext);
  if (!target) return <>{children}</>;
  return <>{createPortal(<div className="mb-3">{children}</div>, target)}</>;
}
