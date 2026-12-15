import type { ReactNode } from "react";
import type { z } from "zod";
import type { Definitions, ComponentName } from "../definitions";

/** Playground renderer props after bindings resolve (children already React nodes). */
export type Props<K extends ComponentName> = z.output<Definitions[K]["props"]> & {
  action?: () => void;
  setValue?: (value: unknown) => void;
};

export type RendererProps<K extends ComponentName = ComponentName> = {
  props: Props<K>;
  /** Optional A2UI render context (row open / actions). */
  context?: {
    dispatchAction: (action: {
      event: { name: string; context?: Record<string, unknown> };
    }) => void;
  };
};

export type Renderer<K extends ComponentName = ComponentName> = (
  p: RendererProps<K>,
) => ReactNode;

export type RendererMap<Keys extends ComponentName> = {
  [K in Keys]: Renderer<K>;
};
