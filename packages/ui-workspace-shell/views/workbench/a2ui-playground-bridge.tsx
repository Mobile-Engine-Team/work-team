import { createElement, type ComponentType, type ReactNode } from "react";
import { Catalog } from "@a2ui/web_core/catalog";
import { createComponentImplementation } from "@a2ui/react";
import { standardUI } from "@copilotkit/react-core/v2/generative-ui";
import { standardA2uiCatalog } from "./a2ui-contract";
import { layoutRenderers } from "../../playground-a2ui/catalog/renderers/layout";
import { contentRenderers } from "../../playground-a2ui/catalog/renderers/content";
import { dataRenderers } from "../../playground-a2ui/catalog/renderers/data";
import { chartRenderers } from "../../playground-a2ui/catalog/renderers/charts";
import { mapRenderers } from "../../playground-a2ui/catalog/renderers/maps";
import { inputRenderers } from "../../playground-a2ui/catalog/renderers/inputs";
import { feedbackRenderers } from "../../playground-a2ui/catalog/renderers/feedback";
import { domainRenderers } from "../../playground-a2ui/catalog/renderers/domain";
import { BlueprintFrame } from "../../playground-a2ui/catalog/renderers/blueprint";
import { DesignSystemProvider } from "../../playground-a2ui/design-systems/context";
import type { RendererProps as A2RendererProps } from "./a2ui-ui";

const ownRenderers: Record<string, (p: { props: Record<string, unknown> }) => ReactNode> = {
  ...layoutRenderers,
  ...contentRenderers,
  ...dataRenderers,
  ...chartRenderers,
  ...mapRenderers,
  ...inputRenderers,
  ...feedbackRenderers,
  ...domainRenderers,
  Blueprint: BlueprintFrame as (p: { props: Record<string, unknown> }) => ReactNode,
};

const CHILD_KEYS = new Set([
  "children",
  "child",
  "header",
  "footer",
  "content",
  "trigger",
  "leading",
  "trailing",
  "media",
  "actions",
]);

function resolveTree(
  value: unknown,
  buildChild: (id: string) => ReactNode,
): unknown {
  if (typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) {
    // Likely a component id reference; only resolve when caller asks via known keys.
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      typeof item === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(item)
        ? buildChild(item)
        : resolveTree(item, buildChild),
    );
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    // Template list: { componentId, path } — leave for engine; no child to build.
    if (typeof obj.componentId === "string" && typeof obj.path === "string") {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (CHILD_KEYS.has(k) && typeof v === "string") out[k] = buildChild(v);
      else if (CHILD_KEYS.has(k) && Array.isArray(v))
        out[k] = v.map((id) =>
          typeof id === "string" ? buildChild(id) : resolveTree(id, buildChild),
        );
      else out[k] = resolveTree(v, buildChild);
    }
    return out;
  }
  return value;
}

function wrapOwn(name: string, Render: (p: { props: Record<string, unknown> }) => ReactNode) {
  return function OwnNode(input: A2RendererProps) {
    const resolved = resolveTree(input.props, input.buildChild) as Record<
      string,
      unknown
    >;
    if (Array.isArray(input.props.children)) {
      resolved.children = input.props.children.map((id: string) =>
        input.buildChild(id),
      );
    }
    return createElement(
      "div",
      { className: "a2-node", "data-a2-type": name },
      createElement(Render as ComponentType<{ props: Record<string, unknown> }>, {
        props: resolved,
      }),
    );
  };
}

function wrapStandard(name: string, Base: ComponentType<Record<string, unknown>>) {
  return function StdNode(input: A2RendererProps) {
    const props = {
      ...(resolveTree(input.props, input.buildChild) as Record<string, unknown>),
    };
    if (Array.isArray(input.props.children)) {
      props.children = input.props.children.map((id: string) =>
        input.buildChild(id),
      );
    }
    return createElement(
      "span",
      { className: "a2-std", "data-a2-type": name },
      createElement(Base, props),
    );
  };
}

const implementations = [...standardA2uiCatalog.components.values()].map((api) => {
  const own = ownRenderers[api.name];
  if (own) {
    return createComponentImplementation(api, wrapOwn(api.name, own) as never);
  }
  const std = standardUI.components.get(api.name as never) as
    | { component: ComponentType<Record<string, unknown>> }
    | undefined;
  if (std?.component) {
    return createComponentImplementation(
      api,
      wrapStandard(api.name, std.component) as never,
    );
  }
  // Unknown: empty placeholder so catalog validation still paints the rest.
  return createComponentImplementation(api, (input: A2RendererProps) =>
    createElement(
      "div",
      { className: "a2-node", "data-a2-type": api.name },
      Array.isArray(input.props.children)
        ? input.props.children.map((id: string) => input.buildChild(id))
        : null,
    ),
  );
});

export const reactPlaygroundCatalog = new Catalog(
  standardA2uiCatalog.id,
  "v1.0",
  implementations,
);

/** Wrap a standard board with playground design-system context (default CopilotKit). */
export function PlaygroundSurfaceHost({ children }: { children: ReactNode }) {
  return (
    <DesignSystemProvider draws>
      <div className="a2-surface-host a2ui-surface" data-ds="copilotkit">
        {children}
      </div>
    </DesignSystemProvider>
  );
}
