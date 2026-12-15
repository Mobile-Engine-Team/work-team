import { useEffect, useState, useRef, Component, type ReactNode } from "react";
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core/processing";
import type { ActionListener } from "@a2ui/web_core/state";
import { a2uiData, validateA2ui, A2UI_SDK, isStandardCatalog } from "./a2ui-contract";
import { reactAnswerCatalog } from "./a2ui-renderers";
import {
  reactStandardCatalog,
  PlaygroundSurfaceHost,
} from "./a2ui-standard-renderers";
import { AnswerUiScopeContext } from "./a2ui-ui";
import type { DynamicAnswer, DynamicSection } from "./dynamic-contract";
import { text } from "../team/client";

export function createAnswerSurface(
  answer: DynamicAnswer,
  section: DynamicSection,
  onAction: ActionListener,
) {
  const errors: unknown[] = [];
  const processor = new MessageProcessor<ReactCatalogComponent>(
    [reactAnswerCatalog, reactStandardCatalog],
    onAction,
    {
      version: "v1.0",
      // CopilotKit-style: keep applying good ops; report bad ones without aborting.
      reportErrorsOnly: true,
      errorHandler: (error) => errors.push(error),
    },
  );
  // Host MessageProcessor is UAX #31; section ids from CopilotKit often use hyphens.
  const surfaceId = `a${answer.attemptId}_${section.id}`.replace(/-/g, "_");
  let seq = -1;
  let disposed = false;
  const attempt = answer.attemptId;
  let hash = "";
  let warnings: string[] = [];
  const update = (next: DynamicAnswer, nextSection: DynamicSection) => {
    if (disposed || next.attemptId !== attempt || next.seq <= seq) return false;
    if (hash && hash !== nextSection.hash)
      throw Error("surface_version_changed");
    const beforeErrors = errors.length;
    const data = a2uiData(next, nextSection);
    const definition = validateA2ui(nextSection.surface, data);
    warnings = [...definition.warnings];
    const catalogId = isStandardCatalog(definition.catalogId)
      ? reactStandardCatalog.id
      : reactAnswerCatalog.id;
    if (seq === -1)
      processor.processMessages({
        version: "1.0",
        createSurface: { surfaceId, catalogId },
      });
    processor.processMessages({
      version: "1.0",
      updateDataModel: { surfaceId, path: "/", value: data },
    });
    if (hash !== nextSection.hash)
      processor.processMessages({
        version: "1.0",
        updateComponents: { surfaceId, components: definition.components },
      });
    // Do not fail-closed: partial surfaces still paint. Soft-warn instead.
    if (errors.length > beforeErrors)
      warnings.push(`processor:${errors.length - beforeErrors}`);
    seq = next.seq;
    hash = nextSection.hash;
    return true;
  };
  try {
    update(answer, section);
  } catch (e) {
    processor.dispose();
    throw e;
  }
  const surface = processor.model.getSurface(surfaceId);
  if (!surface) {
    processor.dispose();
    throw Error("missing_surface");
  }
  return {
    surface,
    hash: section.hash,
    get warnings() {
      return warnings;
    },
    update,
    dispose() {
      if (!disposed) {
        disposed = true;
        processor.dispose();
      }
    },
  };
}
function SurfaceContent({
  answer,
  section,
  onAction,
  fallback,
}: {
  answer: DynamicAnswer;
  section: DynamicSection;
  onAction: ActionListener;
  fallback: ReactNode;
}) {
  const [runtime, setRuntime] = useState<ReturnType<
    typeof createAnswerSurface
  > | null>(null);
  const [failed, setFailed] = useState(false);
  const [partial, setPartial] = useState(false);
  const callback = useRef(onAction);
  callback.current = onAction;
  useEffect(() => {
    setFailed(false);
    setPartial(false);
    let active: ReturnType<typeof createAnswerSurface> | undefined;
    try {
      active = createAnswerSurface(answer, section, (a) => callback.current(a));
      setRuntime(active);
      setPartial(active.warnings.length > 0);
    } catch {
      setFailed(true);
    }
    return () => {
      active?.dispose();
    };
  }, [answer.attemptId, section.id, section.hash]);
  useEffect(() => {
    if (runtime && runtime.hash === section.hash) {
      try {
        runtime.update(answer, section);
        setPartial(runtime.warnings.length > 0);
      } catch {
        // Keep the last good surface when a follow-up update fails.
        setPartial(true);
      }
    }
  }, [runtime, answer, section]);
  if (failed) return fallback;
  const catalogId =
    section.surface &&
    typeof section.surface === "object" &&
    "catalogId" in (section.surface as object)
      ? String((section.surface as { catalogId?: unknown }).catalogId ?? "")
      : "";
  const standard =
    section.runtime === "a2ui@1.0/standard" || isStandardCatalog(catalogId);
  const body = runtime && (
    <AnswerUiScopeContext.Provider value={section.id}>
      <A2uiSurface surface={runtime.surface} />
    </AnswerUiScopeContext.Provider>
  );
  return (
    <div data-render={A2UI_SDK} data-region={section.id}>
      {partial && (
        <p className="wb-fallback" role="status">
          {text("wb.layoutPartial")}
        </p>
      )}
      {standard ? <PlaygroundSurfaceHost>{body}</PlaygroundSurfaceHost> : body}
    </div>
  );
}

class SurfaceBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
export function AnswerSurface(props: {
  answer: DynamicAnswer;
  section: DynamicSection;
  onAction: ActionListener;
}) {
  const fallback = (
    <div role="status" className="wb-fallback">
      <p>{text("wb.layoutFallback")}</p>
      {(props.section.contentRefs || []).map((id) => (
        <p key={id}>{props.answer.claims[id]?.text}</p>
      ))}
    </div>
  );
  return (
    <SurfaceBoundary
      key={`${props.answer.attemptId}:${props.section.hash}`}
      fallback={fallback}
    >
      <SurfaceContent {...props} fallback={fallback} />
    </SurfaceBoundary>
  );
}
