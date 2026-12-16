/** 配置重载弹窗的变更版本，只跟踪需要重载的本地配置项。技能发布拥有独立状态。 */
let localEpoch = 0;
let localItemCount = 0;

/** 本地新增了一个未生效项（`markPendingConfigItem` 真正插入新键时调用）。 */
export function notePendingConfigItemAdded(): void {
  localEpoch += 1;
  localItemCount += 1;
}

/** 未生效项被清空（一次重载成功）——所有项一起生效。 */
export function notePendingConfigItemsCleared(): void {
  localItemCount = 0;
}

/**
 * 当前是否确有**可追踪的待生效变更**（本地按项标记）。
 *
 * 弹窗去重只对这种「批量变更」生效：其它弹窗来源（服务商授权、模型/配置文件变更…）不在签名
 * 覆盖范围内，若也按签名去重，一次决策会把它们后续的弹窗一并吞掉。没有可追踪变更时保持
 * 原有行为（该问就问）。
 */
export function hasTrackedPendingChange(): boolean {
  return localItemCount > 0;
}

export function pendingChangeSignature(): string {
  return String(localEpoch);
}

export function resetPendingChangeSignatureForTests(): void {
  localEpoch = 0;
  localItemCount = 0;
}
