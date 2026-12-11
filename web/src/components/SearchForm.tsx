/**
 * The short hard-criteria form: price, a map of 5 Austin regions, beds, baths, home type,
 * and a free-text box. Every field is optional, so an explorer can submit it empty.
 */
import { useState } from "preact/hooks";
import type { Criteria, HomeType, MapData, RegionId } from "../contract";
import { HOME_TYPE_LABEL, money, priceRange } from "../format";
import { RegionMap } from "./RegionMap";

const ALL_REGIONS: RegionId[] = ["central", "north", "east", "south", "west"];
const ALL_TYPES: HomeType[] = ["house", "townhome", "condo"];

interface Props {
  initial: Criteria;
  map: MapData;
  bounds: { min: number; max: number; step: number };
  notesHint: string;
  error: string | null;
  submitting: boolean;
  /** "Find homes" for a new search; "Update search" when editing from the list. */
  submitLabel: string;
  onSubmit(c: Criteria): void;
  onCancel?(): void;
}

export function SearchForm(p: Props) {
  const [min, setMin] = useState(p.initial.price_min ?? null);
  const [max, setMax] = useState(p.initial.price_max ?? null);
  const [regions, setRegions] = useState<RegionId[]>(p.initial.regions?.length ? p.initial.regions : ALL_REGIONS);
  const [beds, setBeds] = useState(p.initial.beds_min ?? 0);
  const [baths, setBaths] = useState(p.initial.baths_min ?? 0);
  const [types, setTypes] = useState<HomeType[]>(p.initial.home_types?.length ? p.initial.home_types : ALL_TYPES);
  const [notes, setNotes] = useState(p.initial.notes ?? "");

  const toggleType = (t: HomeType) =>
    setTypes((ts) => (ts.includes(t) ? (ts.length > 1 ? ts.filter((x) => x !== t) : ts) : [...ts, t]));

  const submit = (e: Event) => {
    e.preventDefault();
    p.onSubmit({
      price_min: min,
      price_max: max,
      regions,
      beds_min: beds || null,
      baths_min: baths || null,
      home_types: types,
      notes: notes.trim() || null,
    });
  };

  return (
    <form class="card form" onSubmit={submit}>
      <header class="form__head">
        <h1>Let's find your Austin home</h1>
        <p class="muted">The basics take 30 seconds. Then I'll show you 3 homes at a time and learn from what you like.</p>
      </header>

      <div class="form__grid">
        <div class="field field--map">
          <span class="field__label">Where</span>
          <RegionMap map={p.map} selected={regions} onChange={setRegions} />
        </div>

        <div class="form__col">
          <div class="field">
            <span class="field__label">
              Price <span class="field__value">{priceRange(min, max)}</span>
            </span>
            <PriceRange bounds={p.bounds} min={min} max={max} onChange={(a, b) => (setMin(a), setMax(b))} />
          </div>

          <div class="field field--row">
            <Stepper label="Beds" value={beds} max={6} onChange={setBeds} />
            <Stepper label="Baths" value={baths} max={5} onChange={setBaths} />
          </div>

          <div class="field">
            <span class="field__label">Home type</span>
            <div class="chips">
              {ALL_TYPES.map((t) => (
                <button type="button" key={t} class={`chip ${types.includes(t) ? "chip--on" : ""}`} aria-pressed={types.includes(t)} onClick={() => toggleType(t)}>
                  {HOME_TYPE_LABEL[t]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <label class="field">
        <span class="field__label">Anything else?</span>
        <textarea rows={2} maxLength={500} placeholder={p.notesHint} value={notes} onInput={(e) => setNotes(e.currentTarget.value)} />
      </label>

      {p.error && (
        <div class="banner banner--error" role="alert">
          {p.error}
        </div>
      )}

      <footer class="form__foot">
        {p.onCancel && (
          <button type="button" class="btn btn--ghost" onClick={p.onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" class="btn btn--primary btn--lg" disabled={p.submitting}>
          {p.submitting ? "Finding homes…" : p.submitLabel}
        </button>
      </footer>
    </form>
  );
}

/** Two thumbs on one track. The ends mean "no min" / "no max" ($2M+). */
function PriceRange({ bounds, min, max, onChange }: { bounds: Props["bounds"]; min: number | null; max: number | null; onChange(min: number | null, max: number | null): void }) {
  const lo = min ?? bounds.min;
  const hi = max ?? bounds.max;
  const pct = (v: number) => ((v - bounds.min) / (bounds.max - bounds.min)) * 100;
  const set = (a: number, b: number) => onChange(a <= bounds.min ? null : a, b >= bounds.max ? null : b);
  return (
    <div class="range">
      <div class="range__track">
        <div class="range__fill" style={{ left: `${pct(lo)}%`, right: `${100 - pct(hi)}%` }} />
      </div>
      <input
        type="range"
        aria-label="Minimum price"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        value={lo}
        onInput={(e) => set(Math.min(Number(e.currentTarget.value), hi - bounds.step), hi)}
      />
      <input
        type="range"
        aria-label="Maximum price"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        value={hi}
        onInput={(e) => set(lo, Math.max(Number(e.currentTarget.value), lo + bounds.step))}
      />
      <div class="range__ends muted">
        <span>{money(bounds.min)}</span>
        <span>{money(bounds.max)}+</span>
      </div>
    </div>
  );
}

function Stepper({ label, value, max, onChange }: { label: string; value: number; max: number; onChange(v: number): void }) {
  return (
    <div class="stepper">
      <span class="field__label">{label}</span>
      <div class="stepper__ctl">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>
          −
        </button>
        <output aria-live="polite">{value ? `${value}+` : "Any"}</output>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          +
        </button>
      </div>
    </div>
  );
}
