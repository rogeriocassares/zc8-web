import { AdvancedMarker, APIProvider, Map } from "@vis.gl/react-google-maps";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { runtimeConfigQuery } from "@/lib/config";
import { PIN_HEX, type MapPin } from "@/lib/facilities";
import { t } from "@/i18n";
import { PLACE_ZOOM, useCurrentLocation } from "@/lib/geolocation";
import { MyLocation } from "@/components/MyLocation";
import { AddressSearch } from "@/components/AddressSearch";

// Click (or drag the pin) to say where the problem is. Other open requests show as small dots so
// the reporter sees when it's already been reported.
export function PointPicker({ value, onChange, others = [], height = 220 }: { value: { lat: number; lng: number } | null; onChange: (p: { lat: number; lng: number }) => void; others?: MapPin[]; height?: number }) {
  const { org } = useParams({ strict: false }) as { org?: string };
  const { data: config } = useQuery(runtimeConfigQuery(org));
  // no pin yet: open where the person is (they're usually reporting what's in front of them)
  const geo = useCurrentLocation(!value);
  if (!config) return <div className="rounded-lg border bg-muted" style={{ height }} />;
  if (!config.googleMapsApiKey) return <p className="rounded-lg border bg-muted p-3 text-xs text-muted-foreground">{t("maps.keyRequired")}</p>;
  return (
    <div className="relative overflow-hidden rounded-lg border" style={{ height }}>
      <APIProvider apiKey={config.googleMapsApiKey}>
        <Map
          mapTypeId="satellite"
          mapId={config.googleMapId || import.meta.env.VITE_GOOGLE_MAP_ID || "DEMO_MAP_ID"}
          defaultCenter={value ?? geo.pos ?? { lat: 0, lng: 0 }}
          defaultZoom={value || geo.pos ? PLACE_ZOOM : 2}
          gestureHandling="greedy"
          disableDefaultUI
          zoomControl
          className="h-full w-full"
          onClick={(e) => e.detail.latLng && onChange({ lat: e.detail.latLng.lat, lng: e.detail.latLng.lng })}
        >
          <MyLocation follow={value ? null : geo.pos} />
          <AddressSearch onFound={onChange} />
          {others.map((p) => (
            <AdvancedMarker key={p.id} position={{ lat: p.lat, lng: p.lng }} title={`${p.code} · ${p.title}`} zIndex={1}>
              <span className="block size-3 rounded-full border-2 border-white shadow" style={{ background: PIN_HEX[p.color] }} />
            </AdvancedMarker>
          ))}
          {value && (
            <AdvancedMarker position={value} draggable zIndex={10} onDragEnd={(e) => e.latLng && onChange({ lat: e.latLng.lat(), lng: e.latLng.lng() })}>
              <svg width="28" height="38" viewBox="0 0 28 38" aria-hidden>
                <path d="M14 0C6.3 0 0 6.2 0 13.9 0 24.3 14 38 14 38s14-13.7 14-24.1C28 6.2 21.7 0 14 0z" fill="#0f172a" stroke="white" strokeWidth="2" />
                <circle cx="14" cy="14" r="5" fill="white" />
              </svg>
            </AdvancedMarker>
          )}
        </Map>
      </APIProvider>
    </div>
  );
}
