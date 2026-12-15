import {
  createElement,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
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
import { A2uiNodeBoundary } from "./a2ui-node-boundary";

// Component schemas validate the dynamic props before this renderer dispatch boundary.
const ownRenderers = {
  ...layoutRenderers,
  ...contentRenderers,
  ...dataRenderers,
  ...chartRenderers,
  ...mapRenderers,
  ...inputRenderers,
  ...feedbackRenderers,
  ...domainRenderers,
  Blueprint: BlueprintFrame as (p: { props: Record<string, unknown> }) => ReactNode,
} as unknown as Record<
  string,
  (p: {
    props: Record<string, unknown>;
    context: A2RendererProps["context"];
  }) => ReactNode
>;

// A2UI receives unknown streamed props; render only string child references.
function childIds(props: unknown): string[] | undefined {
  if (!props || typeof props !== "object" || !("children" in props) || !Array.isArray(props.children)) return undefined;
  return props.children.filter((id): id is string => typeof id === "string");
}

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

function isPathBinding(value: unknown): value is { "@path"?: string; path?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    (typeof obj["@path"] === "string" && Object.keys(obj).length === 1) ||
    (typeof obj.path === "string" &&
      !("componentId" in obj) &&
      Object.keys(obj).every((k) => k === "path" || k === "@path"))
  );
}

/** A2UI 1.0 DynamicValue uses `@path`; agents often emit legacy `path`. */
function resolveDataBinding(
  value: unknown,
  context: A2RendererProps["context"],
): unknown {
  if (!isPathBinding(value)) return value;
  const path =
    typeof value["@path"] === "string" ? value["@path"] : String(value.path);
  const stillBound = (v: unknown) => isPathBinding(v) || v === value || v === undefined;
  try {
    const resolved = context.dataContext.resolveDynamicValue({ "@path": path });
    if (!stillBound(resolved)) return resolved;
  } catch {
    /* fall through */
  }
  try {
    const fromModel = context.dataContext.dataModel?.get?.(path);
    if (!stillBound(fromModel)) return fromModel;
  } catch {
    /* fall through */
  }
  // Last resort: walk the model root (same shape a2uiData writes).
  try {
    let cur: unknown = context.dataContext.dataModel?.get?.("/");
    if (!path.startsWith("/")) return value;
    for (const part of path.slice(1).split("/")) {
      if (cur == null || typeof cur !== "object") return value;
      cur = (cur as Record<string, unknown>)[part];
    }
    return cur === undefined ? value : cur;
  } catch {
    return value;
  }
}

function bindingPaths(value: unknown, out: string[] = []): string[] {
  if (isPathBinding(value)) {
    out.push(
      typeof value["@path"] === "string" ? value["@path"]! : String(value.path),
    );
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) bindingPaths(item, out);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>))
      bindingPaths(v, out);
  }
  return out;
}

function wrapOwn(
  name: string,
  Render: (p: {
    props: Record<string, unknown>;
    context: A2RendererProps["context"];
  }) => ReactNode,
) {
  return function OwnNode(input: A2RendererProps) {
    const paths = bindingPaths(input.props);
    const [, bump] = useState(0);
    useEffect(() => {
      const model = input.context.dataContext.dataModel as
        | {
            subscribe?: (
              path: string,
              cb: (v: unknown) => void,
            ) => { unsubscribe: () => void };
          }
        | undefined;
      if (!model?.subscribe || !paths.length) return;
      const subs = paths.map((path) =>
        model.subscribe!(path, () => bump((n) => n + 1)),
      );
      return () => {
        for (const s of subs) s.unsubscribe();
      };
    }, [input.context, paths.join("|")]);

    const resolved = resolveTree(input.props, input.buildChild) as Record<
      string,
      unknown
    >;
    const children = childIds(input.props);
    if (children) {
      resolved.children = children.map((id: string) =>
        input.buildChild(id),
      );
    }
    for (const [key, value] of Object.entries(resolved)) {
      if (CHILD_KEYS.has(key)) continue;
      resolved[key] = resolveDataBinding(value, input.context);
    }
    // Own chart/map nodes also need a real box — `.a2-node` defaults to
    // display:contents, which collapses ResponsiveContainer width to 0.
    const needsBox =
      name === "Chart" || name.endsWith("Chart") || name === "MapView";
    return createElement(
      A2uiNodeBoundary,
      { name },
      createElement(
        "div",
        {
          className: needsBox ? "a2-node a2-std-box" : "a2-node",
          "data-a2-type": name,
          ...(needsBox
            ? { style: { display: "block", width: "100%", minWidth: 0 } }
            : null),
        },
        createElement(
          Render as ComponentType<{
            props: Record<string, unknown>;
            context: A2RendererProps["context"];
          }>,
          { props: resolved, context: input.context },
        ),
      ),
    );
  };
}

function wrapStandard(name: string, Base: ComponentType<Record<string, unknown>>) {
  return function StdNode(input: A2RendererProps) {
    const props = {
      ...(resolveTree(input.props, input.buildChild) as Record<string, unknown>),
    };
    const children = childIds(input.props);
    if (children) {
      props.children = children.map((id: string) =>
        input.buildChild(id),
      );
    }
    // Chart/map need a real layout box — display:contents parents make
    // Recharts ResponsiveContainer measure width as 0.
    const needsBox = name === "Chart" || name.endsWith("Chart") || name === "MapView";
    return createElement(
      A2uiNodeBoundary,
      { name },
      createElement(
        needsBox ? "div" : "span",
        {
          className: needsBox ? "a2-std a2-std-box" : "a2-std",
          "data-a2-type": name,
          ...(needsBox
            ? { style: { display: "block", width: "100%", minWidth: 0 } }
            : null),
        },
        createElement(Base, props),
      ),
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
      childIds(input.props)?.map((id) => input.buildChild(id)) ?? null,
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
      <div
        className="a2-surface-host a2ui-surface"
        data-ds="copilotkit"
        data-a2ui-theme="playground"
      >
        {children}
      </div>
    </DesignSystemProvider>
  );
}
