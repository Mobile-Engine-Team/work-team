import { z } from "zod";
import { Catalog } from "@a2ui/web_core/catalog";
import document from "./answer-catalog.json";
import standardDocument from "./standard-catalog.json";
import type { DynamicAnswer, DynamicSection } from "./dynamic-contract";
import { distributionSchema } from "./a2ui-distribution";
import { repairComponent } from "../../playground-a2ui/a2ui/repair";
export const A2UI_SDK = "workbench-a2ui@1";
export const A2UI_RUNTIME = "a2ui@1.0/react@0.15.0";
export const ANSWER_CATALOG_ID = document.catalogId;
export const STANDARD_CATALOG_ID = standardDocument.catalogId;
export const a2uiCatalog = Catalog.fromJson(document);
export const standardA2uiCatalog = Catalog.fromJson(standardDocument);
const componentId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const surfaceComponents = z
  .array(
    z
      .object({ id: componentId, component: z.string() })
      .catchall(z.unknown()),
  )
  .min(1)
  .max(120);
export const a2uiSurfaceSchema = z
  .object({
    catalogId: z.union([
      z.literal(ANSWER_CATALOG_ID),
      z.literal(STANDARD_CATALOG_ID),
    ]),
    components: surfaceComponents,
  })
  .strict();
export type SurfaceDefinition = z.infer<typeof a2uiSurfaceSchema>;
export type ValidatedSurface = SurfaceDefinition & { warnings: string[] };
export function isStandardCatalog(catalogId: string) {
  return catalogId === STANDARD_CATALOG_ID;
}
export function catalogFor(catalogId: string) {
  if (isStandardCatalog(catalogId)) return standardA2uiCatalog;
  return a2uiCatalog;
}
export function a2uiData(answer: DynamicAnswer, section: DynamicSection) {
  const records: Record<string, Record<string, Record<string, unknown>>> = {};
  const collections: Record<string, Record<string, unknown>[]> = {};
  const refs =
    section.dataRefs?.length
      ? section.dataRefs
      : Object.keys(answer.datasets || {});
  for (const id of refs) {
    const ds = answer.datasets[id];
    // Bindings may land before rows (or a ref may be stale); paint empty
    // instead of blanking the whole surface.
    if (!ds) {
      records[id] = {};
      collections[id] = [];
      continue;
    }
    records[id] = Object.fromEntries(
      ds.rows.map((row) => [String(row.id), row]),
    );
    collections[id] = ds.rows;
  }
  // Skip missing claims/facts so one stale ref does not blank the surface.
  const claims = Object.fromEntries(
    (section.contentRefs || []).flatMap((id) => {
      const claim = answer.claims[id];
      if (!claim) return [];
      // Go encodes empty reference slices as null. A2UI's dynamic list
      // bindings require arrays, including on restored historical answers.
      return [[id, { ...claim, evidenceIds: claim.evidenceIds ?? [], factIds: claim.factIds ?? [] }]];
    }),
  );
  const facts = Object.fromEntries(
    (answer.contents[section.id]?.facts || []).flatMap((b) => {
      const fact = answer.facts[b.id];
      return fact ? [[b.id, fact]] : [];
    }),
  );
  return { records, collections, claims, facts };
}
// Properties whose values must be canonical server-normalized bindings.
const TRUSTED = ["text", "rows", "value", "evidenceIds", "factIds", "data"];
// `data` is only read through JSON pointers, so any snapshot shape is accepted.

type SurfaceComp = { id: string; component: string } & Record<string, unknown>;

/**
 * `@a2ui/web_core` MessageProcessor enforces UAX #31 ids (no hyphens).
 * CopilotKit agents commonly emit `stat-total` / `demo-board-1`; rewrite for
 * the host processor without changing the on-wire answer payload.
 */
function hostSafeIds(components: SurfaceComp[]): SurfaceComp[] {
  const map = new Map<string, string>();
  for (const c of components) {
    const next = c.id.replace(/-/g, "_");
    if (next !== c.id) map.set(c.id, next);
  }
  if (!map.size) return components;
  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") return map.get(value) ?? value;
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (
        typeof obj.componentId === "string" &&
        typeof obj.path === "string" &&
        map.has(obj.componentId)
      )
        return { ...obj, componentId: map.get(obj.componentId) };
      return Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [k, rewrite(v)]),
      );
    }
    return value;
  };
  return components.map(
    (c) =>
      rewrite({ ...c, id: map.get(c.id) ?? c.id }) as SurfaceComp,
  );
}

/**
 * Keep the root tree; drop bad/unreachable nodes instead of blanking the board.
 * Returns null when root itself is missing (nothing left to paint).
 */
function pruneToRoot(
  components: SurfaceComp[],
  warnings: string[],
): SurfaceComp[] | null {
  const nodes = new Map<string, SurfaceComp>();
  for (const node of components) {
    if (nodes.has(node.id)) {
      warnings.push(`duplicate:${node.id}`);
      continue;
    }
    const next = { ...node } as SurfaceComp;
    if (Array.isArray(next.children)) {
      const kids = next.children.filter(
        (id): id is string => typeof id === "string",
      );
      if (kids.length !== next.children.length)
        warnings.push(`invalid_children:${node.id}`);
      next.children = kids;
    }
    nodes.set(node.id, next);
  }
  if (!nodes.has("root")) return null;
  for (const node of nodes.values()) {
    const kids = node.children;
    if (!Array.isArray(kids)) continue;
    const before = kids.length;
    const next = kids.filter(
      (id): id is string => typeof id === "string" && nodes.has(id),
    );
    node.children = next;
    if (next.length !== before) warnings.push(`dangling_children:${node.id}`);
  }
  const seen = new Set<string>();
  const walk = (id: string, depth: number) => {
    const n = nodes.get(id);
    if (!n || seen.has(id) || depth > 12) return;
    seen.add(id);
    const kids = n.children;
    if (Array.isArray(kids))
      kids.forEach((c) => {
        if (typeof c === "string") walk(c, depth + 1);
      });
  };
  walk("root", 0);
  if (seen.size !== nodes.size)
    warnings.push(`unreachable:${nodes.size - seen.size}`);
  return [...seen].map((id) => nodes.get(id)!);
}

/**
 * Standard / playground path: CopilotKit's repair (upgradeBindings + Zod coerce),
 * not the workbench's hand-rolled binding rules. Bad nodes are skipped so the
 * rest of the surface still paints (same idea as CopilotKit per-part fallback).
 */
function validateStandardA2ui(
  definition: SurfaceDefinition,
): ValidatedSurface {
  const warnings: string[] = [];
  const repaired: SurfaceComp[] = [];
  for (const raw of definition.components) {
    const node = raw as SurfaceComp;
    if (!standardA2uiCatalog.components.has(node.component)) {
      warnings.push(`unknown_component:${node.component}`);
      continue;
    }
    try {
      const { component } = repairComponent(
        node as { id: string; component: string } & Record<string, unknown>,
      );
      repaired.push(component as SurfaceComp);
    } catch {
      warnings.push(`repair_failed:${node.id}`);
    }
  }
  const pruned = pruneToRoot(hostSafeIds(repaired), warnings);
  if (!pruned?.length) throw Error("missing_root");
  return { catalogId: definition.catalogId, components: pruned, warnings };
}

export function validateA2ui(raw: unknown, data: unknown): ValidatedSurface {
  const definition = a2uiSurfaceSchema.parse(raw);
  if (isStandardCatalog(definition.catalogId))
    return validateStandardA2ui(definition);

  const warnings: string[] = [];
  const pointer = (path: string): unknown => {
    let value: unknown = data;
    if (!path.startsWith("/")) throw Error("absolute_path_required");
    for (const p of path.slice(1).split("/")) {
      const key = p.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
        throw Error("unknown_binding");
      value = Reflect.get(value, key);
    }
    return value;
  };
  const bindingPath = (v: object) => {
    if (Object.hasOwn(v, "@path"))
      return z.object({ "@path": z.string() }).strict().parse(v)["@path"];
  };
  const visitValue = (v: unknown, key: string): void => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const path = bindingPath(v);
      if (path) {
        const patterns: Record<string, RegExp> = {
          rows: /^\/collections\/[^/]+$/,
          value: /^\/(records\/[^/]+\/[^/]+\/[^/]+|facts\/[^/]+\/value)$/,
          text: /^\/claims\/[^/]+\/text$/,
          evidenceIds: /^\/claims\/[^/]+\/evidenceIds$/,
          factIds: /^\/claims\/[^/]+\/factIds$/,
          data: /^\/facts\/[^/]+\/value$/,
        };
        if (!patterns[key]?.test(path)) throw Error("out_of_scope_binding");
        const resolved = pointer(path);
        if (key === "text" && typeof resolved !== "string")
          throw Error("invalid_text_binding");
        if (
          ["rows", "evidenceIds", "factIds"].includes(key) &&
          !Array.isArray(resolved)
        )
          throw Error("invalid_array_binding");
        if (key === "data" && !distributionSchema.safeParse(resolved).success)
          throw Error("invalid_distribution_binding");
        if (key === "value" && distributionSchema.safeParse(resolved).success)
          throw Error("distribution_requires_data");
        return;
      }
      if (TRUSTED.includes(key)) throw Error("trusted_binding_required");
      for (const [k, x] of Object.entries(v)) {
        if (
          [
            "__proto__",
            "constructor",
            "prototype",
            "@call",
            "call",
            "path",
          ].includes(k)
        )
          throw Error("forbidden_property");
        visitValue(x, k);
      }
    } else if (Array.isArray(v) && !TRUSTED.includes(key))
      v.forEach((x) => visitValue(x, key));
    else if (TRUSTED.includes(key)) throw Error("trusted_binding_required");
  };
  const catalog = a2uiCatalog;
  const kept: SurfaceComp[] = [];
  const ids = new Set<string>();
  for (const node of definition.components) {
    if (ids.has(node.id)) throw Error("duplicate_component");
    ids.add(node.id);
    const api = catalog.components.get(node.component);
    if (!api) {
      warnings.push(`unknown_component:${node.component}`);
      continue;
    }
    try {
      const { id: _id, component: _component, ...props } = node;
      api.schema.parse(props);
      visitValue(props, "");
      kept.push(node as SurfaceComp);
    } catch (err) {
      if (err instanceof Error && ["unknown_binding", "out_of_scope_binding", "forbidden_property", "absolute_path_required"].includes(err.message)) throw err;
      warnings.push(
        `skip:${node.id}:${err instanceof Error ? err.message : "invalid"}`,
      );
    }
  }
  const pruned = pruneToRoot(hostSafeIds(kept), warnings);
  if (!pruned?.length) throw Error("missing_root");
  return { catalogId: definition.catalogId, components: pruned, warnings };
}

// A2UI is also the transport for plain chat. Only content widgets make a board;
// prose and layout wrappers do not, even when the model queried workspace data.
const textAndLayout = new Set([
  "Prose",
  "Stack",
  "Section",
  "Split",
  "Grid",
  "Disclosure",
  "Text",
  "Title",
  "Heading",
  "Caption",
  "Markdown",
  "Column",
  "Row",
  "Box",
  "Card",
  "Divider",
  "Spacer",
]);

function sectionPresentation(answer: DynamicAnswer, id: string): "prose" | "board" | undefined {
  const section = answer.sections[id];
  if (section?.sdk !== A2UI_SDK) return;
  try {
    const { components } = validateA2ui(section.surface, a2uiData(answer, section));
    if (components.some((node) => !textAndLayout.has(node.component))) return "board";
    if (components.some((node) => node.component === "Prose" || node.component === "Markdown" || node.component === "Text"))
      return "prose";
  } catch {
    // Unrecoverable surface (e.g. missing root) — chat keeps prose path.
  }
}

export function isProseAnswer(answer: DynamicAnswer): boolean {
  const sections = answer.plan?.sections.filter(({ id }) => answer.sections[id]) ?? [];
  return sections.length > 0 && sections.every(({ id }) => sectionPresentation(answer, id) === "prose");
}

export function hasBoardSurface(answer: DynamicAnswer): boolean {
  return answer.plan?.sections.some(({ id }) => sectionPresentation(answer, id) === "board") ?? false;
}
