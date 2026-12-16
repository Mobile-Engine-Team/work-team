/**
 * 沙箱生效判据、平台支持判据与错误/异常文案口径的单一来源：错误文案由设置页
 * 沙箱操作使用（会话侧审批失败按 PRD 显示固定恢复指引）。只产出 i18n 键与安全
 * 文本，翻译由调用方经 t() 完成，便于纯函数测试。
 */
import type { SandboxStatus } from "@/app/lib/engine-sandbox";

/**
 * 沙箱当前真正生效的判据：平台受支持且后端已启用（enabled 是落盘值，可能要重启才生效）。
 * 会话侧弹窗、设置卡片与策略读取门禁统一走这里，避免三处各写一遍 `supported && effective`。
 */
export function isSandboxEffective(status: SandboxStatus | null): boolean {
  return status?.supported === true && status.effective === true;
}

const LATIN_LEADING = /^[A-Za-z]/;

/** 服务诊断文本可直接展示的判据：非空，且不是英文技术文案。 */
function isDisplayableDiagnostic(message: string): boolean {
  const value = message.trim();
  return value !== "" && !LATIN_LEADING.test(value);
}

/**
 * 错误展示口径：传输层与运行时错误多为英文技术文案（Failed to fetch、AbortError 等），
 * 直接展示给用户既不可读也无法行动；空文案同理。此时回落到本地化兜底，
 * 其余（本仓沙箱客户端产出的中文业务错误等）原样展示。
 */
export function sandboxErrorText(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  return isDisplayableDiagnostic(error.message) ? error.message.trim() : fallback;
}

export type SandboxFault = SandboxStatus["exceptions"][number];

/**
 * 本机是否具备沙箱组件：沙箱只随 Windows 与 Linux 分发（引擎里 `os === undefined` 即「本平台无沙箱实现」），
 * macOS 尚未接入。因此 macOS 上整套沙箱界面不展示——设置页卡片与审计入口隐藏、会话侧不出现审批与异常提示，
 * 权限档位与自动化的完全访问也不按沙箱口径处理。
 * 非桌面运行（web / dev:ui）读不到桌面桥，按「具备」处理，交回引擎的 `supported` 判断。
 */
export function isSandboxPlatformSupported(): boolean {
  return globalThis.window?.__MOBILEWORK_ELECTRON__?.meta?.platform !== "darwin";
}

/** 只读沙箱状态所需的最小客户端形状：判定处拿到的是各层自己的引擎客户端。 */
export type SandboxStatusReader = { sandbox?: { status(): Promise<SandboxStatus | null> } };

/**
 * 引擎是否按沙箱规则管权限：旧档位、整类授权、自动批准与工具选择都以本判据分叉。
 * 平台不具备沙箱组件（macOS）时为 false，且**不发起状态读取**——macOS 按旧引擎分支处理。
 * `supported` 是引擎自己的平台口径（仅 Windows / Linux 有沙箱实现），比「接口有响应」更贴事实。
 * 读取失败照旧抛出：调用方各自的失败处理（提示、保留人工审批）保持不变。
 */
export async function engineRunsSandbox(client: SandboxStatusReader | null | undefined): Promise<boolean> {
  if (!isSandboxPlatformSupported()) return false;
  const status = await client?.sandbox?.status();
  return status?.supported === true;
}

/**
 * 会话异常卡片的正文口径：服务诊断可读时原样展示，英文技术文案或空值回落产品文案。
 * 异常分类映射（服务 type → PRD 四类文案）待供方给出 type 枚举与样例后再补。
 */
export function sandboxFaultText(message: string, fallback: string): string {
  return isDisplayableDiagnostic(message) ? message.trim() : fallback;
}

/** 取当前应展示的异常：服务不保证有序，按 timestamp 择最新；无异常返回 null。 */
export function latestSandboxFault(status: SandboxStatus | null): SandboxFault | null {
  return (status?.exceptions ?? []).reduce<SandboxFault | null>(
    (latest, item) => (latest === null || item.timestamp > latest.timestamp ? item : latest),
    null,
  );
}

/** 异常身份键：同一条异常只提示一次（收起后不再弹），类型或时间戳变化视为新异常重新提示。 */
export function sandboxFaultKey(fault: SandboxFault): string {
  return `${fault.type}:${fault.timestamp}`;
}
