import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { Map as MlMap, Marker } from "maplibre-gl";
import { ROLE_NAME, fmtClock, haversineM, remainingAt } from "../../shared/protocol";

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
import type { GeoFix, GeoState } from "../lib/geo";
import type { ConnState } from "../lib/socket";
import { circlePolygon, tacticalStyle } from "../lib/mapStyle";
import { ConnPill, GpsPill } from "../components/ui";
import { useNow, type RoomState, type Snapshot } from "./Game";

const STALE_MS = 10_000;
const NEAR_M = 150;
const ANIM_MS = 2800;

interface Tracked {
  marker: Marker;
  el: HTMLDivElement;
  label: HTMLDivElement;
  alias: string;
  from: [number, number];
  to: [number, number];
  t0: number;
}

export default function HiderMap({
  rs,
  snap,
  fix,
  geoState,
  conn,
  offset,
  onLeave,
}: {
  rs: RoomState;
  snap: Snapshot | null;
  fix: GeoFix | null;
  geoState: GeoState;
  conn: ConnState;
  offset: number;
  onLeave: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const meRef = useRef<Marker | null>(null);
  const tracked = useRef(new Map<string, Tracked>());
  const [mapError, setMapError] = useState(false);
  const [follow, setFollow] = useState(true);
  const now = useNow(500);
  const { room, counts } = rs;

  // ---- map setup ----
  useEffect(() => {
    let disposed = false;
    tacticalStyle()
      .then((style) => {
        if (disposed || !box.current) return;
        const map = new maplibregl.Map({
          container: box.current,
          style,
          center: [room.centerLng, room.centerLat],
          zoom: 16,
          attributionControl: { compact: true },
          pitchWithRotate: false,
          dragRotate: false,
        });
        map.touchZoomRotate.disableRotation();
        mapRef.current = map;
        map.on("dragstart", () => setFollow(false));
        map.on("load", () => {
          const zone = circlePolygon(room.centerLat, room.centerLng, room.boundaryRadiusM);
          map.addSource("zone", { type: "geojson", data: zone });
          map.addLayer({ id: "zone-fill", type: "fill", source: "zone", paint: { "fill-color": "#35BFFF", "fill-opacity": 0.06 } });
          map.addLayer({ id: "zone-line", type: "line", source: "zone", paint: { "line-color": "#65D8FF", "line-width": 2, "line-opacity": 0.9 } });
          const b = new maplibregl.LngLatBounds();
          for (const [lng, lat] of zone.geometry.coordinates[0]) b.extend([lng, lat]);
          map.fitBounds(b, { padding: { top: 170, bottom: 130, left: 24, right: 24 }, duration: 0 });
        });
      })
      .catch(() => setMapError(true));
    return () => {
      disposed = true;
      mapRef.current?.remove();
      mapRef.current = null;
      tracked.current.clear();
      meRef.current = null;
    };
  }, [room.centerLat, room.centerLng, room.boundaryRadiusM]);

  // Re-measure the map when the phone returns to the game or the container changes size,
  // otherwise tiles can render into a stale, too-small area.
  useEffect(() => {
    const fit = () => mapRef.current?.resize();
    const onVis = () => document.visibilityState === "visible" && window.setTimeout(fit, 50);
    document.addEventListener("visibilitychange", onVis);
    const ro = box.current ? new ResizeObserver(fit) : null;
    if (box.current) ro!.observe(box.current);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      ro?.disconnect();
    };
  }, []);

  // ---- own marker ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fix) return;
    if (!meRef.current) {
      const el = document.createElement("div");
      el.className = "mk me";
      el.innerHTML = '<div class="radar"></div><div class="p"></div><div class="l">YOU</div>';
      meRef.current = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat([fix.lng, fix.lat]).addTo(map);
    } else meRef.current.setLngLat([fix.lng, fix.lat]);
    if (follow) map.easeTo({ center: [fix.lng, fix.lat], duration: 800 });
  }, [fix, follow]);

  // ---- seeker markers: retarget on every snapshot ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !snap) return;
    const seen = new Set<string>();
    const t = performance.now();
    for (const s of snap.seekers) {
      seen.add(s.id);
      const to: [number, number] = [s.lng, s.lat];
      const cur = tracked.current.get(s.id);
      if (cur) {
        const p = cur.marker.getLngLat();
        cur.from = [p.lng, p.lat];
        cur.to = to;
        cur.t0 = t;
      } else {
        const el = document.createElement("div");
        el.className = "mk";
        const dot = document.createElement("div");
        dot.className = "p";
        const label = document.createElement("div");
        label.className = "l";
        label.textContent = s.alias;
        el.append(dot, label);
        const marker = new maplibregl.Marker({ element: el, anchor: "top" }).setLngLat(to).addTo(map);
        tracked.current.set(s.id, { marker, el, label, alias: s.alias, from: to, to, t0: t });
      }
    }
    // Captured / removed / long-gone Seekers disappear from the map.
    for (const [id, tr] of tracked.current) {
      if (!seen.has(id)) {
        tr.marker.remove();
        tracked.current.delete(id);
      }
    }
  }, [snap]);

  // ---- interpolation loop: glide between snapshots instead of teleporting ----
  useEffect(() => {
    let raf = 0;
    const step = () => {
      const t = performance.now();
      for (const tr of tracked.current.values()) {
        const k = Math.min(1, (t - tr.t0) / ANIM_MS);
        if (k >= 1 && tr.from === tr.to) continue;
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // easeInOutQuad
        tr.marker.setLngLat([tr.from[0] + (tr.to[0] - tr.from[0]) * e, tr.from[1] + (tr.to[1] - tr.from[1]) * e]);
        if (k >= 1) tr.from = tr.to;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ---- stale marking ----
  useEffect(() => {
    if (!snap) return;
    const sinceSnap = Date.now() - snap.recvAt;
    for (const s of snap.seekers) {
      const tr = tracked.current.get(s.id);
      if (!tr) continue;
      const age = s.ageMs + sinceSnap;
      const stale = age > STALE_MS;
      tr.el.classList.toggle("stale", stale);
      tr.label.textContent = stale ? `${tr.alias} · ${Math.round(age / 1000)}s` : tr.alias;
    }
  }, [now, snap]);

  // ---- derived HUD info ----
  const remaining = remainingAt(rs.clock, now, offset);
  const syncedAgo = snap ? Math.round((now - snap.recvAt) / 1000) : null;
  const inZone = fix ? haversineM(fix.lat, fix.lng, room.centerLat, room.centerLng) <= room.boundaryRadiusM : null;
  const sinceSnap = snap ? now - snap.recvAt : 0;
  const near =
    fix && snap
      ? snap.seekers
          .filter((s) => s.ageMs + sinceSnap <= STALE_MS)
          .map((s) => ({ alias: s.alias, d: haversineM(fix.lat, fix.lng, s.lat, s.lng) }))
          .filter((x) => x.d <= NEAR_M)
          .sort((a, b) => a.d - b.d)
      : [];

  let card: { title: string; sub: string; tone: "ok" | "warn" | "err" };
  if (!fix) card = { title: "Finding your GPS…", sub: "Stand in the open for a faster fix.", tone: "warn" };
  else if (inZone === false) card = { title: "You're outside the play zone", sub: "Head back inside the blue circle.", tone: "err" };
  else if (near.length > 0)
    card = {
      title: `${near.length} ${near.length > 1 ? S.many : S.one} within ${NEAR_M} m`,
      sub: `${near[0].alias} is about ${Math.round(near[0].d)} m away`,
      tone: near[0].d < 40 ? "err" : "warn",
    };
  else card = { title: "You are still in the game", sub: `No ${S.many} within ${NEAR_M} m · GPS ±${Math.round(fix.acc)} m`, tone: "ok" };

  const recenter = () => {
    setFollow(true);
    const map = mapRef.current;
    if (map && fix) map.easeTo({ center: [fix.lng, fix.lat], zoom: Math.max(map.getZoom(), 16.5), duration: 600 });
  };

  return (
    <div className="fixed inset-0 overflow-hidden bg-bg">
      {/* inline style: MapLibre's unlayered CSS sets position:relative and would beat Tailwind's `absolute` */}
      <div ref={box} style={{ position: "absolute", inset: 0 }} />
      {mapError && (
        <div className="absolute inset-0 flex items-center justify-center p-8 text-center sub">
          Map tiles couldn't load. {S.one} alerts below still work.
        </div>
      )}

      <div className="hud-panel absolute left-3 right-3 z-10 px-3.5 py-3" style={{ top: "calc(var(--sat) + 10px)" }}>
        <div className="flex items-start justify-between">
          <div>
            <div className="sub text-[11px] tracking-[0.16em]">TIME LEFT</div>
            <div className="timer">{fmtClock(remaining)}</div>
          </div>
          <div className="text-right">
            <div className="sub text-[11px] tracking-[0.16em]">{H.upper}S LEFT</div>
            <div className="timer">
              {counts.hidersRemaining}
              <span className="text-2xl text-muted"> / {counts.hidersTotal}</span>
            </div>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          {conn === "connected" ? (
            <span className="pill">
              <span className={`dot ${syncedAgo != null && syncedAgo <= 6 ? "dot-ok" : "dot-warn"}`} />
              {syncedAgo == null ? "Waiting for sync" : `Synced ${syncedAgo}s ago`}
            </span>
          ) : (
            <ConnPill state={conn} />
          )}
          <GpsPill state={geoState} fix={fix} />
          {inZone != null && (
            <span className="pill">
              <span className={`dot ${inZone ? "dot-ok" : "dot-err"}`} />
              {inZone ? "In zone" : "Out of zone"}
            </span>
          )}
        </div>
      </div>

      <button className="fab absolute right-3.5 z-10" style={{ bottom: "calc(var(--sab) + 108px)" }} onClick={recenter} aria-label="Recenter on me">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={follow ? "#65D8FF" : "#9AAEC2"} strokeWidth="2">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      </button>
      <button className="fab absolute left-3.5 z-10" style={{ bottom: "calc(var(--sab) + 108px)" }} onClick={onLeave} aria-label="Leave game">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#FF6378" strokeWidth="2">
          <path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" />
        </svg>
      </button>

      <div className="absolute left-3 right-3 z-10" style={{ bottom: "calc(var(--sab) + 16px)" }}>
        <div className="hud-panel flex items-center gap-3 px-3.5 py-3" style={{ borderRadius: 18 }}>
          <div
            className="flex h-10 w-10 flex-none items-center justify-center rounded-xl"
            style={{ background: card.tone === "ok" ? "rgba(53,217,154,.14)" : card.tone === "warn" ? "rgba(255,193,90,.14)" : "rgba(255,99,120,.16)" }}
          >
            <span className={`dot ${card.tone === "ok" ? "dot-ok" : card.tone === "warn" ? "dot-warn" : "dot-err"}`} style={{ width: 12, height: 12 }} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold">{card.title}</div>
            <div className="sub truncate text-xs">{card.sub}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
