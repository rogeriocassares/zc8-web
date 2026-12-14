// D104: a place's name with its code as a separate tag -- "[A-201] Laboratório IoT". The code identifies, the name
// describes; a place without a code shows just its name (no empty tag), so a tree that is only partly coded doesn't
// look broken. Plain text (selects, sentences) uses placeLabel ("A-201 · Laboratório IoT") instead.
export function PlaceName({ p, className }: { p: { name: string; code?: string | null }; className?: string }) {
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${className ?? ""}`}>
      {p.code && <span className="shrink-0 rounded bg-muted px-1 font-mono text-[11px] leading-4 font-medium text-muted-foreground">{p.code}</span>}
      <span className="truncate">{p.name}</span>
    </span>
  );
}
