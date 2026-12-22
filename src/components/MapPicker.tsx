import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { Map as MlMap, Marker, GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import { circlePolygon, tacticalStyle } from "../lib/mapStyle";

/** Tap the map to set the play-zone centre; the circle previews the boundary. */
export default function MapPicker({
  lat,
  lng,
  radiusM,
  onChange,
}: {
  lat: number;
  lng: number;
  radiusM: number;
  onChange: (lat: number, lng: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const pin = useRef<Marker | null>(null);
  const cb = useRef(onChange);
  cb.current = onChange;
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [locNote, setLocNote] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    tacticalStyle().then((style) => {
      if (off || !box.current) return;
      const m = new maplibregl.Map({ container: box.current, style, center: [lng, lat], zoom: 14.5, attributionControl: { compact: true }, dragRotate: false });
      map.current = m;
      const el = document.createElement("div");
      el.className = "mk me";
      el.innerHTML = '<div class="p"></div><div class="l">CENTRE</div>';
      pin.current = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat([lng, lat]).addTo(m);
      m.on("load", () => {
        m.addSource("zone", { type: "geojson", data: circlePolygon(lat, lng, radiusM) });
        m.addLayer({ id: "zf", type: "fill", source: "zone", paint: { "fill-color": "#35BFFF", "fill-opacity": 0.08 } });
        m.addLayer({ id: "zl", type: "line", source: "zone", paint: { "line-color": "#65D8FF", "line-width": 2 } });
        const b = new maplibregl.LngLatBounds();
        for (const [x, y] of circlePolygon(lat, lng, radiusM).geometry.coordinates[0]) b.extend([x, y]);
        m.fitBounds(b, { padding: 24, duration: 0 });
      });
      m.on("click", (e: MapMouseEvent) => cb.current(e.lngLat.lat, e.lngLat.lng));
    });
    return () => {
      off = true;
      map.current?.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    pin.current?.setLngLat([lng, lat]);
    const src = map.current?.getSource("zone") as GeoJSONSource | undefined;
    src?.setData(circlePolygon(lat, lng, radiusM));
  }, [lat, lng, radiusM]);

  const flyTo = (la: number, ln: number, zoom = 15.5) => {
    cb.current(la, ln);
    map.current?.easeTo({ center: [ln, la], zoom });
  };

  const useMine = () => {
    setLocating(true);
    setLocError(null);
    setLocNote(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLocating(false);
        flyTo(p.coords.latitude, p.coords.longitude);
        const acc = Math.round(p.coords.accuracy);
        // Laptops have no GPS chip: the browser guesses from Wi-Fi / network and can be kilometres off.
        if (acc > 100)
          setLocNote(
            `This device only knows your location roughly (±${acc >= 1000 ? `${(acc / 1000).toFixed(1)} km` : `${acc} m`}), probably from Wi-Fi rather than GPS. Search for the place or tap the map to correct it.`,
          );
        else setLocNote(`Located within ±${acc} m.`);
      },
      () => {
        setLocating(false);
        setLocError("Couldn't get your location. Search for the place or tap the map instead.");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  return (
    <div>
      <PlaceSearch near={{ lat, lng }} onPick={(la, ln) => { setLocNote(null); flyTo(la, ln, 16); }} />
      <div ref={box} className="mt-2 h-[260px] w-full overflow-hidden rounded-2xl border border-line" />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="sub text-xs">Tap the map to move the centre.</span>
        <button type="button" className="pill" onClick={useMine} disabled={locating}>
          {locating ? "Locating…" : "Use my location"}
        </button>
      </div>
      {locError && <div className="mt-1 text-xs text-warn">{locError}</div>}
      {locNote && <div className={`mt-1 text-xs ${locNote.startsWith("Located") ? "text-ok" : "text-warn"}`}>{locNote}</div>}
    </div>
  );
}

interface Place {
  name: string;
  detail: string;
  lat: number;
  lng: number;
}

/** Free place search (Photon, built on OpenStreetMap; no API key). */
function PlaceSearch({ near, onPick }: { near: { lat: number; lng: number }; onPick: (lat: number, lng: number) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState(false);
  const nearRef = useRef(near);
  nearRef.current = near;
  const skipNext = useRef(false);

  useEffect(() => {
    const term = q.trim();
    if (skipNext.current) {
      skipNext.current = false;
      return;
    }
    if (term.length < 3) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      setBusy(true);
      try {
        const { lat, lng } = nearRef.current;
        const r = await fetch(
          `https://photon.komoot.io/api/?q=${encodeURIComponent(term)}&limit=5&lat=${lat.toFixed(3)}&lon=${lng.toFixed(3)}`,
          { signal: ctrl.signal },
        );
        const j = (await r.json()) as {
          features: { geometry: { coordinates: [number, number] }; properties: Record<string, string | undefined> }[];
        };
        setResults(
          j.features.map((f) => {
            const p = f.properties;
            return {
              name: p.name ?? p.street ?? p.city ?? term,
              detail: [p.district ?? p.locality, p.city, p.state].filter((x, i, a) => x && a.indexOf(x) === i).join(", "),
              lng: f.geometry.coordinates[0],
              lat: f.geometry.coordinates[1],
            };
          }),
        );
      } catch {
        if (!ctrl.signal.aborted) setResults([]);
      } finally {
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }, 450);
    return () => {
      ctrl.abort();
      window.clearTimeout(t);
    };
  }, [q]);

  return (
    <div className="relative">
      <input
        className="input"
        type="search"
        placeholder="Search a place, e.g. Subhanpura Garden"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search for the play-zone location"
      />
      {(busy || results) && (
        <div className="absolute left-0 right-0 top-[52px] z-20 overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
          {busy && !results && <div className="sub px-3 py-2.5 text-sm">Searching…</div>}
          {results && results.length === 0 && <div className="sub px-3 py-2.5 text-sm">No places found.</div>}
          {results?.map((p, i) => (
            <button
              type="button"
              key={i}
              className="row-line block w-full px-3 py-2.5 text-left"
              onClick={() => {
                onPick(p.lat, p.lng);
                skipNext.current = true;
                setQ(p.name);
                setResults(null);
              }}
            >
              <div className="text-sm font-semibold">{p.name}</div>
              {p.detail && <div className="sub text-xs">{p.detail}</div>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
