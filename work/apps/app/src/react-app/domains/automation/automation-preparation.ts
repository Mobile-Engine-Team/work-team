export type AutomationPreparationChanges = Readonly<{
  connectorRegistered: boolean;
  expertInstalled: boolean;
}>;

/**
 * Engine reload is required only when automation preparation changed runtime
 * configuration. Selecting an already registered model is a per-prompt choice
 * and must not turn workspace activity into a launch gate.
 */
export function automationPreparationNeedsReload(
  changes: AutomationPreparationChanges,
): boolean {
  return changes.connectorRegistered
    || changes.expertInstalled;
}
