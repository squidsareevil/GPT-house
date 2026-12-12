/**
 * The 5-region Austin map. Polygons come from the server as [lng, lat] rings; this
 * projects them into an SVG (flipping latitude) and makes each region a toggle.
 * At least one region stays on.
 *
 * Under the zones is Esri's public light/dark gray canvas basemap (raster tiles, no API key),
 * with its street and neighborhood labels drawn again on top of the zones so they stay readable.
 * Everything is in Web Mercator pixel space at one zoom, so tiles and zone outlines line up.
 * The tile host must be in the widget CSP's resourceDomains (src/widget/resource.ts).
 */
import { useState } from "preact/hooks";
import type { MapData, RegionId } from "../contract";
import { useHostGlobal } from "../host";

type LngLat = [number, number];

interface Props {
  map: MapData;
  selected: RegionId[];
  onChange(next: RegionId[]): void;
}

const Z = 11;
const TS = 256;
const PAD = 0.01; // degrees of map shown around the zones
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas";
const LAYERS = {
  light: { base: "World_Light_Gray_Base", ref: "World_Light_Gray_Reference" },
  dark: { base: "World_Dark_Gray_Base", ref: "World_Dark_Gray_Reference" },
};
const tileUrl = (layer: string, x: number, y: number) => `${ESRI}/${layer}/MapServer/tile/${Z}/${y}/${x}`;

/** A tile that fails to load (offline, CSP) hides instead of showing a broken-image icon. */
const hideTile = (e: Event) => ((e.currentTarget as SVGImageElement).style.visibility = "hidden");

/** Web Mercator pixel coordinates at zoom Z. */
const mx = (lng: number) => ((lng + 180) / 360) * TS * 2 ** Z;
const my = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TS * 2 ** Z;
};

/** Area-weighted centroid of a ring: sits inside odd shapes better than a vertex average. */
function labelPoint(ring: [number, number][], fallback: [number, number]): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : fallback;
}

export function RegionMap({ map, selected, onChange }: Props) {
  const [hint, setHint] = useState(false);
  const theme = useHostGlobal("theme") === "dark" ? "dark" : "light";
  const [minLng, minLat, maxLng, maxLat] = map.viewBox;
  const L = mx(minLng - PAD), R = mx(maxLng + PAD), T = my(maxLat + PAD), B = my(minLat - PAD);
  const W = R - L, H = B - T;
  const k = W / 330; // viewBox units per CSS px at the usual rendered width, for label sizes
  const path = (ring: LngLat[]) => ring.map(([lng, lat], i) => `${i ? "L" : "M"}${mx(lng).toFixed(1)},${my(lat).toFixed(1)}`).join("") + "Z";
  const tiles: [number, number][] = [];
  for (let tx = Math.floor(L / TS); tx <= Math.floor(R / TS); tx++)
    for (let ty = Math.floor(T / TS); ty <= Math.floor(B / TS); ty++) tiles.push([tx, ty]);
  const tileLayer = (layer: string) =>
    tiles.map(([tx, ty]) => <image key={`${tx}-${ty}`} href={tileUrl(layer, tx, ty)} x={tx * TS} y={ty * TS} width={TS} height={TS} onError={hideTile} />);

  const toggle = (id: RegionId) => {
    const on = selected.includes(id);
    if (on && selected.length === 1) {
      setHint(true);
      return;
    }
    setHint(false);
    onChange(on ? selected.filter((r) => r !== id) : [...selected, id]);
  };

  const all = selected.length === map.regions.length;
  return (
    <div class="map">
      <svg viewBox={`${L.toFixed(1)} ${T.toFixed(1)} ${W.toFixed(1)} ${H.toFixed(1)}`} role="group" aria-label="Austin regions">
        <rect class="map__land" x={L} y={T} width={W} height={H} />
        <g class="map__tiles" aria-hidden="true">{tileLayer(LAYERS[theme].base)}</g>
        {map.regions.map((r) => {
          const on = selected.includes(r.id);
          return (
            <g
              key={r.id}
              class={`map__region ${on ? "is-on" : ""}`}
              role="checkbox"
              aria-checked={on}
              aria-label={`${r.label} Austin`}
              tabIndex={0}
              onClick={() => toggle(r.id)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  toggle(r.id);
                }
              }}
            >
              <path d={path(r.polygon)} vector-effect="non-scaling-stroke" />
            </g>
          );
        })}
        <g class="map__tiles map__tiles--ref" aria-hidden="true">{tileLayer(LAYERS[theme].ref)}</g>
        <g class="map__labels" aria-hidden="true">
          {map.regions.map((r) => {
            const [lx, ly] = labelPoint(r.polygon, r.centroid);
            return (
              <text
                key={r.id}
                class={`map__label ${selected.includes(r.id) ? "is-on" : ""}`}
                x={mx(lx)}
                y={my(ly)}
                font-size={(r.id === "central" ? 11 : 14) * k}
                style={{ strokeWidth: `${3.5 * k}px` }}
                text-anchor="middle"
                dominant-baseline="middle"
              >
                {r.label}
              </text>
            );
          })}
        </g>
      </svg>
      <div class="map__attr">Map: Esri, HERE, Garmin, © OpenStreetMap contributors</div>
      <div class="map__foot">
        <span class="muted">{hint ? "Keep at least one area." : all ? "All of Austin. Tap an area to leave it out." : `${selected.length} of ${map.regions.length} areas`}</span>
        {!all && (
          <button type="button" class="link" onClick={() => onChange(map.regions.map((r) => r.id))}>
            Select all
          </button>
        )}
      </div>
    </div>
  );
}
