import { useState } from "react";
import { useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { Search, X } from "lucide-react";
import { PLACE_ZOOM, type LatLng } from "@/lib/geolocation";
import { t } from "@/i18n";

type Hit = { label: string; at: LatLng; bounds: { north: number; south: number; east: number; west: number } | null };

// Inside a <Map>: find an address (Google's geocoder, biased to what the map shows) and go there; `onFound` = also use
// the spot (e.g. put a pin there). Lives inside forms, so it is not one: Enter searches without submitting the form.
// Needs the Geocoding API enabled on the org's Google Maps key; when it isn't, says so.
export function AddressSearch({ onFound }: { onFound?: (p: LatLng) => void }) {
  const map = useMap();
  const geocoding = useMapsLibrary("geocoding");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);

  const go = (h: Hit) => {
    if (!map) return;
    if (h.bounds) map.fitBounds(h.bounds, 24);
    else map.setCenter(h.at);
    if ((map.getZoom() ?? 0) < PLACE_ZOOM - 2) map.setZoom(PLACE_ZOOM);
    onFound?.(h.at);
    setHits([]);
    setMsg(null);
  };

  const search = async () => {
    const text = q.trim();
    if (!text || !geocoding || busy) return;
    setBusy(true);
    setMsg(null);
    setHits([]);
    try {
      const bounds = map?.getBounds() ?? undefined;
      const { results } = await new geocoding.Geocoder().geocode({ address: text, bounds });
      type Result = { formatted_address: string; geometry: { location: { lat(): number; lng(): number }; viewport?: { toJSON(): Hit["bounds"] } } };
      const found: Hit[] = (results as Result[]).slice(0, 5).map((r) => {
        const v = r.geometry.viewport?.toJSON() ?? null;
        return { label: r.formatted_address, at: { lat: r.geometry.location.lat(), lng: r.geometry.location.lng() }, bounds: v };
      });
      if (!found.length) setMsg(t("geo.search.none"));
      else if (found.length === 1) go(found[0]!);
      else setHits(found);
    } catch (e) {
      const code = (e as { code?: string }).code ?? String(e);
      setMsg(/ZERO_RESULTS/.test(code) ? t("geo.search.none") : /REQUEST_DENIED/.test(code) ? t("geo.search.denied") : t("geo.search.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="absolute top-2 right-2 z-10 flex w-[min(20rem,calc(100%-9rem))] flex-col items-stretch gap-1">
      <div className="flex items-center rounded-md bg-white text-slate-900 shadow">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault(); // inside the place's form: search, don't save
              void search();
            } else if (e.key === "Escape") setHits([]);
          }}
          placeholder={t("geo.search.placeholder")}
          aria-label={t("geo.search.placeholder")}
          className="h-7 min-w-0 flex-1 rounded-l-md bg-transparent px-2 text-xs outline-none placeholder:text-slate-500"
        />
        <button type="button" onClick={() => void search()} disabled={busy || !q.trim()} title={t("geo.search.go")} aria-label={t("geo.search.go")} className="px-2 text-slate-700 hover:text-slate-950 disabled:opacity-50">
          <Search className="size-3.5" />
        </button>
      </div>
      {hits.length > 0 && (
        <ul className="max-h-48 overflow-y-auto rounded-md bg-white text-xs text-slate-900 shadow">
          {hits.map((h, i) => (
            <li key={i}>
              <button type="button" onClick={() => go(h)} className="w-full px-2 py-1.5 text-left hover:bg-slate-100">
                {h.label}
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setHits([])} className="flex w-full items-center gap-1 px-2 py-1 text-left text-slate-500 hover:bg-slate-100">
              <X className="size-3" /> {t("common.close")}
            </button>
          </li>
        </ul>
      )}
      {msg && <span className="rounded bg-white/90 px-2 py-0.5 text-[11px] text-slate-700 shadow">{msg}</span>}
    </div>
  );
}
