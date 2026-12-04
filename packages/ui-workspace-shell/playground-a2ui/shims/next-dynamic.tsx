import { lazy, Suspense, type ComponentType, type ReactNode } from "react";

type Loader<P> = () => Promise<{ default: ComponentType<P> } | ComponentType<P>>;

/** Vite-friendly stand-in for next/dynamic used by playground MapView. */
export default function dynamic<P extends object>(
  loader: Loader<P>,
  opts?: { ssr?: boolean; loading?: () => ReactNode },
) {
  const Comp = lazy(async () => {
    const mod = await loader();
    if (mod && typeof mod === "object" && "default" in mod) {
      return mod as { default: ComponentType<P> };
    }
    return { default: mod as ComponentType<P> };
  });
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={opts?.loading?.() ?? null}>
        <Comp {...props} />
      </Suspense>
    );
  };
}
