/**
 * The 5-region Austin map. Polygons come from the server as [lng, lat] rings; this
 * projects them into an SVG (flipping latitude) and makes each region a toggle.
 * At least one region stays on.
 */
import { useState } from "preact/hooks";
import type { MapData, RegionId } from "../contract";

interface Props {
  map: MapData;
  selected: RegionId[];
  onChange(next: RegionId[]): void;
}

const W = 320;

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
  const [minLng, minLat, maxLng, maxLat] = map.viewBox;
  // Correct for longitude shrinking with latitude, so Austin isn't stretched sideways.
  const kx = Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
  const H = Math.round((W * (maxLat - minLat)) / ((maxLng - minLng) * kx));
  const x = (lng: number) => ((lng - minLng) / (maxLng - minLng)) * W;
  const y = (lat: number) => ((maxLat - lat) / (maxLat - minLat)) * H;
  const path = (ring: [number, number][]) => ring.map(([lng, lat], i) => `${i ? "L" : "M"}${x(lng).toFixed(1)},${y(lat).toFixed(1)}`).join("") + "Z";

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
      <svg viewBox={`-4 -4 ${W + 8} ${H + 8}`} role="group" aria-label="Austin regions">
        {map.regions.map((r) => {
          const on = selected.includes(r.id);
          const [lx, ly] = labelPoint(r.polygon, r.centroid);
          return (
            <g
              key={r.id}
              class={`map__region map__region--${r.id} ${on ? "is-on" : ""}`}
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
              <path d={path(r.polygon)} />
              <text x={x(lx)} y={y(ly)} text-anchor="middle" dominant-baseline="middle">
                {r.label}
              </text>
            </g>
          );
        })}
      </svg>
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
