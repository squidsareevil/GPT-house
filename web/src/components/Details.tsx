/**
 * Details for one home (a tile was opened). Shows the card data right away, then fills in
 * the full description and facts from get_home_details.
 */
import { useEffect, useState } from "preact/hooks";
import type { DetailsOutput, HomeCard, HomeDetails, QualityKey } from "../contract";
import { HOME_TYPE_LABEL, int, money, moneyFull, placeLine, QUALITY_WORDS, qualityLevel, qualityWord, specLine } from "../format";
import { callTool } from "../host";
import { useRatings } from "../ratings";
import { FeedbackPanel } from "./FeedbackPanel";
import { VerdictButtons } from "./HomeTile";
import { ChevronLeft } from "./Icons";
import { PhotoCarousel } from "./PhotoCarousel";

const QUALITY: [QualityKey, string][] = [
  ["kitchen", "Kitchen"],
  ["bathroom", "Bathrooms"],
  ["bedroom", "Bedrooms"],
  ["living", "Living areas"],
  ["dining", "Dining"],
  ["exterior", "Exterior"],
  ["overall", "Overall"],
];

interface Props {
  home: HomeCard;
  round?: number;
  backLabel: string;
  onBack(): void;
}

export function Details({ home, round, backLabel, onBack }: Props) {
  const r = useRatings();
  const [full, setFull] = useState<HomeDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    callTool<DetailsOutput>("get_home_details", { listing_id: home.listing_id })
      .then((d) => live && setFull(d.home))
      .catch((e) => live && setError(String(e.message ?? e)));
    return () => {
      live = false;
    };
  }, [home.listing_id]);

  const h: HomeCard = { ...home, ...(full ?? {}), slot: home.slot, stretch_reason: home.stretch_reason, why: home.why };
  // The card's factors were scored for this round; details may carry none.
  const factors = (home.top_factors?.length ? home.top_factors : full?.top_factors) ?? [];
  const facts = full ? factRows(full) : [];

  return (
    <div class="card details">
      <button type="button" class="link details__back" onClick={onBack}>
        <ChevronLeft /> {backLabel}
      </button>

      <PhotoCarousel photos={h.photos} alt={h.address} max={40} tall />

      <div class="details__grid">
        <div>
          <div class="details__price">
            {moneyFull(h.price)}
            {h.under_contract && <span class="badge badge--contract">Under contract</span>}
          </div>
          <div class="details__spec">{specLine(h)}</div>
          <h2 class="details__addr">{h.address}</h2>
          <div class="muted">{placeLine(h)}</div>
          {h.stretch_reason && <p class="tile__stretch">{h.stretch_reason}</p>}
          {h.why && <p class="tile__why">{h.why}</p>}
          {factors.length > 0 && (
            <ul class="factors" aria-label="What lifts it for you">
              {factors.map((f) => (
                <li key={f.feature}>{f.label}</li>
              ))}
            </ul>
          )}
        </div>
        <div class="details__rate">
          <VerdictButtons home={h} round={round} />
          {r.editing?.id === h.listing_id && <FeedbackPanel home={h} />}
        </div>
      </div>

      <section class="details__section">
        <h3>Our analysis</h3>
        <ul class="quality">
          {QUALITY.map(([k, label]) => {
            const q = h.quality?.[k];
            return (
              <li key={k}>
                <span>{label}</span>
                <span class="quality__steps" aria-hidden>
                  {QUALITY_WORDS.map((w, i) => (
                    <span key={w} class={i < (qualityLevel(q) ?? 0) ? "is-on" : ""} />
                  ))}
                </span>
                <span class="muted">{qualityWord(q) ?? "Not rated"}</span>
              </li>
            );
          })}
        </ul>
      </section>

      <section class="details__section">
        <h3>About this home</h3>
        <p class="details__desc">{h.description || "No description."}</p>
      </section>

      {facts.length > 0 && (
        <section class="details__section">
          <h3>Facts</h3>
          <dl class="facts">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {!full && !error && <p class="muted">Loading details…</p>}
      {error && <p class="muted">Couldn't load the full details. {error}</p>}
      <p class="fineprint">Sample listing data from Repliers. Photo ratings are automatic and approximate.</p>
    </div>
  );
}

const FACT_LABELS: Record<string, string> = {
  has_pool: "Pool",
  garage_spaces: "Garage spaces",
  hoa_fee_monthly: "HOA",
  lot_sqft: "Lot",
};

const SHOWN_ABOVE = new Set(["lot_acres", "price_per_sqft", "days_on_market", "year_built", "sqft", "beds", "baths"]);

function factRows(h: HomeDetails): [string, string][] {
  const rows: [string, string][] = [];
  if (h.property_type_label || h.home_type) rows.push(["Type", h.property_type_label ?? HOME_TYPE_LABEL[h.home_type!]]);
  if (h.year_built) rows.push(["Built", String(h.year_built)]);
  if (h.lot_acres != null) rows.push(["Lot size", `${h.lot_acres.toFixed(2)} acres`]);
  if (h.sqft && h.price) rows.push(["Price per sq ft", `$${int(h.price / h.sqft)}`]);
  if (h.days_on_market != null) rows.push(["On market", h.days_on_market === 1 ? "1 day" : `${h.days_on_market} days`]);
  for (const [k, v] of Object.entries(h.facts ?? {})) {
    // Skip empties and facts already shown above.
    if (v == null || v === "" || SHOWN_ABOVE.has(k)) continue;
    let text = typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
    if (k === "hoa_fee_monthly" && typeof v === "number") text = v ? `${money(v)}/mo` : "None";
    if (k === "lot_sqft" && typeof v === "number") text = `${int(v)} sq ft`;
    rows.push([FACT_LABELS[k] ?? humanize(k), text]);
  }
  return rows;
}

function humanize(key: string): string {
  const s = key.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
