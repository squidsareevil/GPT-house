/**
 * Fullscreen: the "What I've learned" rail on the left, and two tabs, All matches (the
 * classic Zillow-style list) and Saved homes. The ChatGPT composer stays on top, so the
 * user can keep asking things while browsing.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Common, HomeCard, ListOutput, Rule, SavedOutput, Sort } from "../contract";
import { criteriaLines } from "../format";
import { callTool } from "../host";
import { useRatings } from "../ratings";
import { HomeTile } from "./HomeTile";
import { ChevronLeft, Cross, Sparkle } from "./Icons";

export type Tab = "list" | "saved";

interface Props {
  tab: Tab;
  meta: Common;
  /** Data the model already fetched (when show_list / show_saved opened this widget). */
  initialList: ListOutput | null;
  initialSaved: SavedOutput | null;
  busyRules: Set<string>;
  onTab(t: Tab): void;
  onServerState(s: Common): void;
  onRemoveRule(id: string): void;
  onEditCriteria(): void;
  onBackToRounds(): void;
  onOpenHome(h: HomeCard): void;
}

const SORTS: [Sort, string][] = [
  ["best", "Best match"],
  ["price_asc", "Price: low to high"],
  ["price_desc", "Price: high to low"],
  ["newest", "Newest"],
];

export function Browse(p: Props) {
  return (
    <div class="browse">
      <Rail {...p} />
      <main class="browse__main">
        <div class="browse__top">
          <div class="tabs" role="tablist">
            <button role="tab" type="button" aria-selected={p.tab === "list"} class="tab" onClick={() => p.onTab("list")}>
              All matches
            </button>
            <button role="tab" type="button" aria-selected={p.tab === "saved"} class="tab" onClick={() => p.onTab("saved")}>
              Saved homes{p.meta.saved_count ? ` (${p.meta.saved_count})` : ""}
            </button>
          </div>
          <button type="button" class="btn btn--secondary btn--sm" onClick={p.onBackToRounds}>
            <ChevronLeft /> Back to rounds
          </button>
        </div>
        {p.tab === "list" ? (
          <ListPane initial={p.initialList} onServerState={p.onServerState} onOpenHome={p.onOpenHome} />
        ) : (
          <SavedPane initial={p.initialSaved} onServerState={p.onServerState} onOpenHome={p.onOpenHome} />
        )}
      </main>
    </div>
  );
}

function Rail({ meta, busyRules, onRemoveRule, onEditCriteria }: Props) {
  return (
    <aside class="rail" aria-label="What I've learned">
      <h2 class="rail__title">
        <Sparkle /> What I've learned
      </h2>
      {meta.learned.length === 0 ? (
        <p class="muted">Nothing yet. Rate a few homes and I'll pick up on what you like.</p>
      ) : (
        <>
          {meta.learned_summary && <p class="rail__summary">{meta.learned_summary}</p>}
          <ul class="rules">
            {[...meta.learned]
              .sort((a, b) => b.created_at - a.created_at)
              .map((rule) => (
                <li key={rule.id} class={`rule ${busyRules.has(rule.id) ? "is-busy" : ""}`}>
                  <div>
                    <div class="rule__label">{rule.attribute === "note" ? `Noted: ${rule.label}` : rule.label}</div>
                    <div class="rule__source muted">{sourceText(rule)}</div>
                  </div>
                  <button type="button" class="icon-btn" aria-label={`Forget "${rule.label}"`} onClick={() => onRemoveRule(rule.id)}>
                    <Cross width={14} height={14} />
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
      <p class="rail__hint muted">Wrong guess? Tap × or just tell me in chat.</p>

      <h3 class="rail__sub">Your basics</h3>
      <ul class="rail__criteria">
        {criteriaLines(meta.criteria).map((l) => (
          <li key={l}>{l}</li>
        ))}
        {meta.criteria.notes && <li class="muted">"{meta.criteria.notes}"</li>}
      </ul>
      <button type="button" class="link" onClick={onEditCriteria}>
        Edit
      </button>
    </aside>
  );
}

function sourceText(rule: Rule): string {
  if (rule.source === "chip") return rule.chip ? `From "${rule.chip}"` : "From your ratings";
  if (rule.source === "text") return rule.attribute === "note" ? "From your notes (not scored)" : "From what you wrote";
  return "Added by you";
}

function ListPane({ initial, onServerState, onOpenHome }: { initial: ListOutput | null; onServerState(s: Common): void; onOpenHome(h: HomeCard): void }) {
  const [sort, setSort] = useState<Sort>(initial?.sort ?? "best");
  const [homes, setHomes] = useState<HomeCard[]>(initial?.homes ?? []);
  const [page, setPage] = useState(initial?.page ?? 0);
  const [meta, setMeta] = useState({ total: initial?.total ?? 0, has_more: initial?.has_more ?? true });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may write; a late "Load more" from an old sort is dropped.
  const latest = useRef(0);

  const load = async (nextSort: Sort, nextPage: number) => {
    const mine = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const out = await callTool<ListOutput>("show_list", { sort: nextSort, page: nextPage });
      if (mine !== latest.current) return;
      setHomes((hs) => (nextPage === 1 ? out.homes : [...hs, ...out.homes]));
      setPage(out.page);
      setMeta({ total: out.total, has_more: out.has_more });
      onServerState(out);
    } catch (e) {
      if (mine === latest.current) setError(String((e as Error).message ?? e));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  };

  // Fetch page 1 unless the model already did (first run only), and again on every sort change.
  const firstRun = useRef(true);
  useEffect(() => {
    const reuse = firstRun.current && initial;
    firstRun.current = false;
    if (!reuse) void load(sort, 1);
  }, [sort]);

  return (
    <section class="pane">
      <div class="pane__bar">
        <span class="muted">{homes.length || !loading ? `${meta.total}${meta.has_more && homes.length >= meta.total ? "+" : ""} homes fit your basics` : "Loading…"}</span>
        <label class="select">
          <span class="sr-only">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.currentTarget.value as Sort)}>
            {SORTS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <div class="banner banner--error">{error}</div>}
      <div class="grid">
        {homes.map((h) => (
          <HomeTile key={h.listing_id} home={h} variant="list" onOpen={onOpenHome} />
        ))}
        {loading && homes.length === 0 && [0, 1, 2, 3, 4, 5].map((i) => <div key={i} class="tile tile--skeleton" />)}
      </div>
      {meta.has_more && homes.length > 0 && (
        <div class="pane__more">
          <button type="button" class="btn btn--secondary" disabled={loading} onClick={() => load(sort, page + 1)}>
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </section>
  );
}

function SavedPane({ initial, onServerState, onOpenHome }: { initial: SavedOutput | null; onServerState(s: Common): void; onOpenHome(h: HomeCard): void }) {
  const r = useRatings();
  const [homes, setHomes] = useState<HomeCard[] | null>(initial?.homes ?? null);
  const [error, setError] = useState<string | null>(null);

  // Always refresh: ratings may have changed since the model fetched it.
  useEffect(() => {
    callTool<SavedOutput>("show_saved")
      .then((out) => {
        setHomes(out.homes);
        onServerState(out);
      })
      .catch((e) => setError(String(e.message ?? e)));
  }, []);

  const shown = (homes ?? []).filter((h) => r.ratingOf(h)?.verdict === "like");
  return (
    <section class="pane">
      {error && <div class="banner banner--error">{error}</div>}
      {homes && shown.length === 0 && <p class="empty muted">No saved homes yet. Tap Like on a home and it lands here, with your notes.</p>}
      <div class="grid">
        {homes === null && !error && [0, 1, 2].map((i) => <div key={i} class="tile tile--skeleton" />)}
        {shown.map((h) => {
          const rating = r.ratingOf(h)!;
          return (
            <HomeTile key={h.listing_id} home={h} variant="saved" onOpen={onOpenHome}>
              <p class="saved__why">
                {h.rated_round ? <strong>Round {h.rated_round}: </strong> : null}
                {[rating.chips.join(", "), rating.note ? `"${rating.note}"` : ""].filter(Boolean).join(". ") || <span class="muted">No notes</span>}
              </p>
              <button type="button" class="link link--danger" onClick={() => r.remove(h)}>
                Remove
              </button>
            </HomeTile>
          );
        })}
      </div>
    </section>
  );
}
