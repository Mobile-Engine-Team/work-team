import { Component, createElement, type ComponentType, type ReactNode } from "react";
import { text } from "../team/client";

/** Per-node fallback — keep the rest of the surface when one component throws. */
export class A2uiNodeBoundary extends Component<
  { name?: string; children?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    // Surface stays up; one bad node must not blank the board.
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="status"
        className="a2-node-fallback"
        data-a2-type={this.props.name || "unknown"}
      >
        {text("wb.componentFallback")}
      </div>
    );
  }
}

export function withNodeBoundary<P extends object>(
  name: string,
  Inner: ComponentType<P>,
): ComponentType<P> {
  function Bound(props: P) {
    return createElement(
      A2uiNodeBoundary,
      { name },
      createElement(Inner, props),
    );
  }
  Bound.displayName = `A2uiBound(${name})`;
  return Bound;
}
