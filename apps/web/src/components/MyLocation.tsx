import { useEffect, useRef, useState } from "react";
import { useMap } from "@vis.gl/react-google-maps";
import { LocateFixed } from "lucide-react";
import { locate, PLACE_ZOOM, type LatLng } from "@/lib/geolocation";
import { t } from "@/i18n";

// Inside a <Map>: a "My location" button (centers and zooms in on where the person is), and, with `follow`, the first
// position that arrives moves the map there once -- unless the person already moved it.
export function MyLocation({ follow, onLocated }: { follow?: LatLng | null; onLocated?: (p: LatLng) => void }) {
  const map = useMap();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const moved = useRef(false);
  const done = useRef(false);

  useEffect(() => {
    if (!map) return;
    const l = map.addListener("dragstart", () => (moved.current = true));
    return () => l.remove();
  }, [map]);

  useEffect(() => {
    if (!map || !follow || done.current || moved.current) return;
    done.current = true;
    map.setCenter(follow);
    map.setZoom(PLACE_ZOOM);
  }, [map, follow]);

  const go = async () => {
    setBusy(true);
    setMsg(null);
    const s = await locate();
    setBusy(false);
    if (!s.pos) return setMsg(s.status === "denied" ? t("geo.denied") : t("geo.unavailable"));
    map?.setCenter(s.pos);
    map?.setZoom(PLACE_ZOOM);
    onLocated?.(s.pos);
  };

  return (
    <div className="absolute top-2 left-2 z-10 flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => void go()}
        disabled={busy}
        className="flex items-center gap-1 rounded-md bg-white px-2 py-1 text-xs font-medium text-slate-900 shadow hover:bg-slate-100 disabled:opacity-60"
        title={t("geo.myLocationHelp")}
      >
        <LocateFixed className="size-3.5" /> {busy ? t("geo.locating") : t("geo.myLocation")}
      </button>
      {msg && <span className="rounded bg-white/90 px-2 py-0.5 text-[11px] text-slate-700 shadow">{msg}</span>}
    </div>
  );
}
