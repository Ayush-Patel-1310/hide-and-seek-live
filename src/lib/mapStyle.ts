import { setWorkerUrl, type StyleSpecification } from "maplibre-gl";

setWorkerUrl("/vendor/maplibre-gl-worker.mjs");

// OpenFreeMap: free vector tiles, no API key, no usage limits. Recoloured to our navy palette.
const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
let cached: Promise<StyleSpecification> | null = null;

export function tacticalStyle(): Promise<StyleSpecification> {
  cached ??= fetch(STYLE_URL)
    .then((r) => r.json() as Promise<StyleSpecification>)
    .then((style) => {
      for (const l of style.layers) {
        const id = l.id;
        const layer = l as { type: string; paint?: Record<string, unknown> };
        const p = (layer.paint ??= {});
        if (l.type === "background") p["background-color"] = "#070C14";
        else if (l.type === "fill" && /water/.test(id)) p["fill-color"] = "#0A1A2C";
        else if (l.type === "fill" && /park|landcover|landuse|grass|wood/.test(id)) {
          p["fill-color"] = "#0B1F22";
          p["fill-opacity"] = 0.9;
        } else if (l.type === "fill" && /building/.test(id)) p["fill-color"] = "#0E1726";
        else if (l.type === "line" && /road|highway|street|path|bridge|tunnel|rail/.test(id)) p["line-color"] = "#22344B";
        else if (l.type === "symbol") {
          p["text-color"] = "#6F8399";
          p["text-halo-color"] = "#05080D";
        }
      }
      return style;
    })
    .catch((e) => {
      cached = null;
      throw e;
    });
  return cached;
}

export function circlePolygon(lat: number, lng: number, radiusM: number, steps = 96): { type: "Feature"; properties: Record<string, never>; geometry: { type: "Polygon"; coordinates: [number, number][][] } } {
  const pts: [number, number][] = [];
  const latR = (lat * Math.PI) / 180;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    pts.push([lng + (radiusM / (111320 * Math.cos(latR))) * Math.cos(a), lat + (radiusM / 110540) * Math.sin(a)]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [pts] } };
}
