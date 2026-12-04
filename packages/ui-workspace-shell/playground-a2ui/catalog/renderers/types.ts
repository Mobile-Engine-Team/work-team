import type { ReactNode } from "react";

/** Playground renderer props after bindings resolve (children already React nodes). */
export type Props = Record<string, unknown> & {
  action?: () => void;
  setValue?: (value: unknown) => void;
};

export type RendererProps<_K extends string = string> = {
  props: Props;
  /** Optional A2UI render context (row open / actions). */
  context?: {
    dispatchAction: (action: {
      event: { name: string; context?: Record<string, unknown> };
    }) => void;
  };
};

export type Renderer<_K extends string = string> = (
  p: RendererProps<_K>,
) => ReactNode;

export type RendererMap<Keys extends string> = {
  [K in Keys]: Renderer<K>;
};
