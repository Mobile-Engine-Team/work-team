import type { SkillOverrides } from "./skill-enablement";

export type SkillRegistryChange = {
  accountId: string;
};

type SkillRegistryChangeListener = (change: SkillRegistryChange) => void | Promise<unknown>;

const listeners = new Set<SkillRegistryChangeListener>();

export function subscribeSkillRegistryChanged(listener: SkillRegistryChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function notifySkillRegistryChanged(change: SkillRegistryChange): Promise<void> {
  await Promise.all(Array.from(listeners, (listener) => listener(change)));
}

export async function changeSkillEnabled(options: {
  accountId: string;
  skillId: string;
  enabled: boolean;
  updateKey: (
    skillId: string,
    update: (current: SkillOverrides[string] | undefined) => SkillOverrides[string],
  ) => Promise<void>;
}): Promise<void> {
  await options.updateKey(options.skillId, current => ({ ...current, enabled: options.enabled }));
  await notifySkillRegistryChanged({ accountId: options.accountId });
}

export function resetSkillRegistryChangedListenersForTests(): void { listeners.clear(); }
