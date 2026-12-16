/**
 * Global DOM event fired when new providers become available in the
 * workspace — regardless of whether they came from cloud sync, local
 * config changes, or manual setup.
 *
 * Listeners (e.g. the global NewProvidersToast) should use this to
 * show a notification.
 */
export const newProvidersEvent = "openwork-new-providers-available";
export const workspaceModelsInvalidatedEvent = "openwork-workspace-models-invalidated";

export type WorkspaceModelsInvalidatedDetail = {
  workspaceId?: string;
  reason: "model-config" | "provider-auth" | "engine-reload" | "catalog" | "provider-updated";
};

export function workspaceModelsInvalidationApplies(
  workspaceId: string,
  detail: WorkspaceModelsInvalidatedDetail | null | undefined,
): boolean {
  return !detail?.workspaceId || detail.workspaceId === workspaceId;
}

export type NewProviderInfo = {
  id: string;
  name: string;
  providerId: string;
  firstModelId?: string;
  firstModelName?: string;
};

export type NewProvidersEventDetail = {
  providers: NewProviderInfo[];
  newProviderCount?: number;
  newModelCount?: number;
  /** Where the change originated. "sign_in" is suppressed by the toast
   *  because the onboarding page handles first-time notification. */
  source: "cloud_sync" | "local_config" | "models_refresh" | "sign_in";
};

export function dispatchNewProviders(detail: NewProvidersEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<NewProvidersEventDetail>(newProvidersEvent, { detail }),
  );
}

export function dispatchWorkspaceModelsInvalidated(
  detail: WorkspaceModelsInvalidatedDetail,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<WorkspaceModelsInvalidatedDetail>(workspaceModelsInvalidatedEvent, { detail }),
  );
}
