/**
 * 桌面端「组织限制」检查的唯一入口。
 *
 * MobileWork 已下线云端控制平面（Den）集成，不再从云端下发 desktop policy，
 * 因此这里固定为「不限制」。保留原有类型与 provider 判定语义，供模型列表等
 * 历史调用点统一消费；若未来重新引入策略来源，只需替换本文件实现，避免各
 * 调用点各自维护判断。
 */

export type DesktopAppRestrictionKey =
  | "allowCustomProviders"
  | "allowZenModel"
  | "allowMultipleWorkspaces";

export type DesktopAppRestrictionChecker = (input: {
  restriction: DesktopAppRestrictionKey;
}) => boolean;

/** 无任何组织限制：所有功能均不受限。 */
export const NO_DESKTOP_RESTRICTIONS: DesktopAppRestrictionChecker = () => false;

export const DESKTOP_RESTRICTION_OPENCODE_PROVIDER_ID = "opencode";

export function isDesktopProviderBlocked(input: {
  providerId: string;
  checkRestriction: DesktopAppRestrictionChecker;
}) {
  const providerId = input.providerId.trim().toLowerCase();
  if (!providerId) return false;

  if (providerId === DESKTOP_RESTRICTION_OPENCODE_PROVIDER_ID) {
    return input.checkRestriction({ restriction: "allowZenModel" });
  }

  return false;
}

export function isDesktopModelBlocked(input: {
  model: { providerID: string };
  checkRestriction: DesktopAppRestrictionChecker;
}) {
  return isDesktopProviderBlocked({
    providerId: input.model.providerID,
    checkRestriction: input.checkRestriction,
  });
}
