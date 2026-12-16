// handleDesktopInvoke 按 case 簇拆分后,簇内 switch 的 default 返回该哨兵,
// 由 ipc/index.mjs 的链式 dispatch 识别「本簇不处理」并继续下一个簇。
export const NOT_HANDLED = Symbol("desktopInvokeNotHandled");
