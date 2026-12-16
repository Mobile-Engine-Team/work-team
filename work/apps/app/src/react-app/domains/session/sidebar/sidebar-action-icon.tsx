/** @jsxImportSource react */
export function SidebarActionIcon({ src }: { src: string }) {
  return (
    <span
      className="size-4 shrink-0 bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]"
      style={{ maskImage: `url("${src}")`, WebkitMaskImage: `url("${src}")` }}
      aria-hidden
    />
  );
}
