import { useContext, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { Ctx } from "./group-context";
import type { Trace } from "./SignalChart";

// Series chips (SignalChart.tsx): which traces a chart shows -- its own picks, else its
// ChartGroup's page-wide filter, else all.
export const keyOf = (tr: Trace) => tr.key ?? tr.label;

// A chart's own picks, held by its owner (ChartsBoard's card shows Clear next to the chart's name).
export type Picks = [string[], Dispatch<SetStateAction<string[]>>];

// Which series a chart shows: its own picks, else the group's filter, else all.
export function useShownTraces(traces: Trace[], held?: Picks) {
  const group = useContext(Ctx);
  const local = useState<string[]>([]);
  const [picked, setPicked] = held ?? local;
  const keys = useMemo(() => [...new Set(traces.map(keyOf))], [traces]);
  const own = picked.filter((k) => keys.includes(k));
  const global = group?.filter ?? [];
  const selection = own.length ? own : global;
  const selKey = selection.join("|");
  const shown = useMemo(() => {
    const sel = selKey ? selKey.split("|") : [];
    return sel.length ? traces.filter((tr) => sel.includes(keyOf(tr))) : traces;
  }, [traces, selKey]);
  const toggle = (k: string) => setPicked((p) => {
    // The first click while the group filter applies starts from what is on screen.
    const base = p.filter((x) => keys.includes(x)).length ? p : global.filter((x) => keys.includes(x));
    return base.includes(k) ? base.filter((x) => x !== k) : [...base, k];
  });
  // own: this chart's own picks are in effect (its Clear button), not the group's filter
  return { shown, keys, selection, own: own.length > 0, toggle, reset: () => setPicked([]) };
}

