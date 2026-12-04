/**
 * Design-system overrides. Default CopilotKit look uses catalog renderers as-is.
 * Extra skins (shadcn/material/byoc) can be re-enabled once their assets are
 * installed in this workspace; keeping them out avoids missing optional CSS deps.
 */
import type { ComponentType } from "react";
import { useDesignSystem } from "./context";
import type { DesignSystemId } from "./registry";

type AnyComponent = ComponentType<never>;
type Overrides = {
  standard: Record<string, AnyComponent>;
  own: Record<string, AnyComponent>;
};

const EMPTY: Overrides = { standard: {}, own: {} };

const OVERRIDES: Record<DesignSystemId, Overrides> = {
  copilotkit: EMPTY,
  shadcn: EMPTY,
  material: EMPTY,
  byoc: EMPTY,
};

export function useOverride(kind: keyof Overrides, name: string) {
  const { id } = useDesignSystem();
  return OVERRIDES[id][kind][name];
}

export const overrideCount = (id: DesignSystemId) =>
  Object.keys(OVERRIDES[id].standard).length +
  Object.keys(OVERRIDES[id].own).length;
