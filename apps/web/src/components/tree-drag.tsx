// D104/D134: drag and drop in a tree (Places' place tree, Energy / Water › Supply). One item is dragged at a time; its
// value lives here because dataTransfer can't be read during dragover. A row's upper third = before it, lower third =
// after it, the middle = into it (a line shows where it lands, a ring means "into"); `rows = false` = "into" only.
import { useState } from "react";

export type Where = "before" | "after" | "into";

export function treeDrag<T>() {
  let dragging: T | null = null;

  // props for the element that starts the drag
  const handle = (item: T, enabled: boolean, label: string) =>
    enabled
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            dragging = item;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", label);
          },
          onDragEnd: () => {
            dragging = null;
          },
        }
      : { draggable: false };

  function DropTarget({ accepts, onDrop, rows = true, className, children, style }: { accepts: (d: T, w: Where) => boolean; onDrop: (d: T, w: Where) => void; rows?: boolean; className?: string; children: React.ReactNode; style?: React.CSSProperties }) {
    const [over, setOver] = useState<Where | null>(null);
    const zone = (e: React.DragEvent<HTMLDivElement>): Where => {
      if (!rows) return "into";
      const r = e.currentTarget.getBoundingClientRect();
      const y = (e.clientY - r.top) / Math.max(1, r.height);
      return y < 0.3 ? "before" : y > 0.7 ? "after" : "into";
    };
    const mark = over === "before" ? "shadow-[inset_0_2px_0_0_var(--color-primary)]" : over === "after" ? "shadow-[inset_0_-2px_0_0_var(--color-primary)]" : over === "into" ? "ring-2 ring-primary" : "";
    return (
      <div
        className={`${className ?? ""} ${mark}`}
        style={style}
        onDragOver={(e) => {
          const w = zone(e);
          if (dragging !== null && accepts(dragging, w)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== w) setOver(w);
          } else if (over) setOver(null);
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          e.preventDefault();
          const w = zone(e);
          setOver(null);
          const d = dragging;
          dragging = null;
          if (d !== null && accepts(d, w)) onDrop(d, w);
        }}
      >
        {children}
      </div>
    );
  }

  return { handle, DropTarget };
}
