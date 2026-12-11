/**
 * App shell: picks the screen from the tool output's `view`, owns the shared state
 * (latest learned preferences, ratings, the batch on this card) and persists what must
 * survive a reload in widgetState.
 *
 *   form ──start_search──► batch ──"new batch" (follow-up message)──► model calls next_batch
 *                            │                                         (a new card appears)
 *                            └──"full list" / "saved"──► browse (fullscreen) ──back──► batch
 *   Any tile ──► details (in place, with Back)
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { BatchOutput, Common, Criteria, FormOutput, HomeCard, ListOutput, MapData, SavedOutput, StateUpdate, ToolOutput } from "./contract";
import { isError, SUPPORTED_MAJOR } from "./contract";
import { callTool, host, useHostGlobal } from "./host";
import { RatingProvider, useRatingApi, type RatingMap } from "./ratings";
import { BatchCard } from "./components/BatchCard";
import { roundMessage } from "./followup";
import { Browse, type Tab } from "./components/Browse";
import { Details } from "./components/Details";
import { SearchForm } from "./components/SearchForm";
import { regionsForWidget } from "../../src/regions.js";

/** Same regions the server sends with the form; bundled so "Edit" works from any card. */
const FALLBACK_MAP: MapData = regionsForWidget();
const FALLBACK_BOUNDS = { min: 200_000, max: 2_000_000, step: 25_000 };
const FALLBACK_HINT = "e.g. Good schools, a home office, no HOA";

/** What survives a reload of this card (window.openai.widgetState). Keep it small. */
interface Persisted {
  v: 1;
  /** Batch 1 when this card started as the form and flipped in place. */
  batch: BatchOutput | null;
  ratings: RatingMap;
  /** This round's feedback went to the model. */
  sent: boolean;
}

type Screen = { kind: "form"; editing: boolean } | { kind: "batch" } | { kind: "browse"; tab: Tab } | { kind: "error"; message: string };

export function App() {
  const output = useHostGlobal("toolOutput") ?? null;
  const theme = useHostGlobal("theme") ?? "light";
  const displayMode = useHostGlobal("displayMode") ?? "inline";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useIntrinsicHeight();

  if (!output) return <Loading />;
  // Re-mount when ChatGPT hands this card a different tool result.
  return <Card key={keyOf(output)} output={output} fullscreen={displayMode === "fullscreen"} />;
}

function Card({ output, fullscreen }: { output: ToolOutput; fullscreen: boolean }) {
  const persisted = useRef<Persisted>(loadPersisted()).current;
  const initial = useMemo(() => initialState(output, persisted), []);

  const [screen, setScreen] = useState<Screen>(initial.screen);
  const [form, setForm] = useState<FormOutput | null>(initial.form);
  const [batch, setBatch] = useState<BatchOutput | null>(initial.batch);
  const [meta, setMeta] = useState<Common | null>(initial.meta);
  const [sent, setSent] = useState(persisted.sent);
  const [details, setDetails] = useState<HomeCard | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(initial.formError);
  const [toast, setToast] = useState<string | null>(null);
  const [listKey, setListKey] = useState(0);

  const state = useRef<Persisted>({ ...persisted, batch: initial.persistBatch });
  const persist = (patch: Partial<Persisted>) => {
    state.current = { ...state.current, ...patch };
    host.setWidgetState(state.current);
  };

  const showError = (message: string) => {
    setToast(message);
    setTimeout(() => setToast((t) => (t === message ? null : t)), 4000);
  };

  const lockedIds = useMemo(() => new Set(sent && batch ? batch.homes.map((h) => h.listing_id) : []), [sent, batch]);
  const ratings = useRatingApi({
    initial: persisted.ratings,
    chipOptions: meta?.chip_options ?? { like: [], pass: [] },
    lockedIds,
    onChange: (map) => persist({ ratings: map }),
    onServerState: (s: StateUpdate) => setMeta(s),
    onError: showError,
  });

  // A list or saved card opened by the model asks for fullscreen right away.
  useEffect(() => {
    if (initial.screen.kind === "browse" && !fullscreen) void host.requestDisplayMode("fullscreen");
  }, []);

  // Fullscreen follows the screen: browse wants room, everything else is inline.
  const goBrowse = (tab: Tab) => {
    setDetails(null);
    setScreen({ kind: "browse", tab });
    if (!fullscreen) void host.requestDisplayMode("fullscreen");
  };
  const goRounds = () => {
    setDetails(null);
    void host.requestDisplayMode("inline");
    if (batch) setScreen({ kind: "batch" });
    else void host.sendFollowUp("Let's go back to rounds. Show me the next batch.");
  };

  // Actions ----------------------------------------------------------------

  const startSearch = async (criteria: Criteria) => {
    setSubmitting(true);
    setFormError(null);
    try {
      const out = await callTool<BatchOutput>("start_search", { criteria });
      setBatch(out);
      setMeta(out);
      setScreen({ kind: "batch" });
      persist({ batch: slim(out), sent: false });
    } catch (e) {
      setFormError(String((e as Error).message ?? e));
    } finally {
      setSubmitting(false);
    }
  };

  const updateCriteria = async (criteria: Criteria) => {
    setSubmitting(true);
    setFormError(null);
    try {
      const out = await callTool<StateUpdate>("update_preferences", { criteria });
      setMeta(out);
      setListKey((k) => k + 1);
      setScreen({ kind: "browse", tab: "list" });
    } catch (e) {
      setFormError(String((e as Error).message ?? e));
    } finally {
      setSubmitting(false);
    }
  };

  const removeRule = async (id: string) => {
    setBusy((b) => new Set(b).add(id));
    try {
      setMeta(await callTool<StateUpdate>("update_preferences", { remove: [id] }));
    } catch (e) {
      showError(String((e as Error).message ?? e));
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(id);
        return n;
      });
    }
  };

  const nextBatch = async () => {
    if (!batch) return;
    setSending(true);
    try {
      await host.sendFollowUp(roundMessage(batch, ratings.ratingOf));
      setSent(true);
      persist({ sent: true });
    } catch (e) {
      showError(String((e as Error).message ?? e));
    } finally {
      setSending(false);
    }
  };

  // Render -----------------------------------------------------------------

  let body;
  if (details) {
    body = (
      <Details
        home={details}
        round={screen.kind === "batch" ? batch?.round : undefined}
        backLabel={screen.kind === "browse" ? (screen.tab === "saved" ? "Back to saved homes" : "Back to all matches") : "Back to this round"}
        onBack={() => setDetails(null)}
      />
    );
  } else if (screen.kind === "error") {
    body = (
      <div class="card">
        <div class="banner banner--error" role="alert">
          {screen.message}
        </div>
        <p class="muted">Try asking again in chat.</p>
      </div>
    );
  } else if (screen.kind === "form") {
    const criteria = screen.editing ? meta!.criteria : (form?.criteria ?? {});
    body = (
      <SearchForm
        key={screen.editing ? "edit" : "new"}
        initial={criteria}
        map={form?.map ?? FALLBACK_MAP}
        bounds={form?.price_bounds ?? FALLBACK_BOUNDS}
        notesHint={form?.notes_hint ?? FALLBACK_HINT}
        error={formError}
        submitting={submitting}
        submitLabel={screen.editing ? "Update search" : "Find homes"}
        onSubmit={screen.editing ? updateCriteria : startSearch}
        onCancel={screen.editing ? () => setScreen({ kind: "browse", tab: "list" }) : undefined}
      />
    );
  } else if (screen.kind === "batch" && batch && meta) {
    body = (
      <BatchCard
        batch={batch}
        meta={meta}
        sent={sent}
        sending={sending}
        busyPills={busy}
        onRemovePill={removeRule}
        onNextBatch={nextBatch}
        onFullList={() => goBrowse("list")}
        onOpenSaved={() => goBrowse("saved")}
        onOpenHome={setDetails}
      />
    );
  } else if (screen.kind === "browse" && meta) {
    body = (
      <Browse
        key={listKey}
        tab={screen.tab}
        meta={meta}
        initialList={listKey === 0 && output.view === "list" ? (output as ListOutput) : null}
        initialSaved={output.view === "saved" ? (output as SavedOutput) : null}
        busyRules={busy}
        onTab={(tab) => setScreen({ kind: "browse", tab })}
        onServerState={setMeta}
        onRemoveRule={removeRule}
        onEditCriteria={() => {
          setFormError(null);
          setScreen({ kind: "form", editing: true });
        }}
        onBackToRounds={goRounds}
        onOpenHome={setDetails}
      />
    );
  } else {
    body = <Loading />;
  }

  return (
    <RatingProvider value={ratings}>
      <div class={`app ${fullscreen ? "app--full" : "app--inline"}`}>
        {body}
        {toast && (
          <div class="toast" role="alert">
            {toast}
          </div>
        )}
      </div>
    </RatingProvider>
  );
}

// Helpers ------------------------------------------------------------------

function Loading() {
  return (
    <div class="app app--inline">
      <div class="card loading" aria-busy="true">
        <div class="tiles">
          {[0, 1, 2].map((i) => (
            <div key={i} class="tile tile--skeleton" />
          ))}
        </div>
      </div>
    </div>
  );
}

function keyOf(o: ToolOutput): string {
  if (isError(o)) return `error:${o.error}`;
  if (o.view === "details") return `details:${o.home.listing_id}`;
  return `${o.view}:${o.search_id}:${o.round}`;
}

function loadPersisted(): Persisted {
  const s = host.initialWidgetState<Persisted>();
  return s?.v === 1 ? s : { v: 1, batch: null, ratings: {}, sent: false };
}

function initialState(output: ToolOutput, persisted: Persisted) {
  const base = { form: null as FormOutput | null, batch: null as BatchOutput | null, meta: null as Common | null, formError: null as string | null, persistBatch: persisted.batch };
  const version = "contract_version" in output ? output.contract_version : null;
  if (version && Number(version.split(".")[0]) !== SUPPORTED_MAJOR) {
    console.warn(`[home-finder] tool contract ${version}, widget supports ${SUPPORTED_MAJOR}.x`);
  }

  if (isError(output)) {
    // start_search errors come back as the form (with its fields) plus `error`.
    if (output.view === "form") {
      return { ...base, screen: { kind: "form", editing: false } as Screen, form: output as unknown as FormOutput, formError: output.error };
    }
    return { ...base, screen: { kind: "error", message: output.error } as Screen };
  }
  switch (output.view) {
    case "form":
      // A form that already flipped to batch 1 comes back as that batch after a reload.
      if (persisted.batch) {
        return { ...base, screen: { kind: "batch" } as Screen, form: output, batch: persisted.batch, meta: persisted.batch as Common };
      }
      return { ...base, screen: { kind: "form", editing: false } as Screen, form: output, meta: output, formError: output.error ?? null };
    case "batch":
      return { ...base, screen: { kind: "batch" } as Screen, batch: output, meta: output };
    case "list":
      return { ...base, screen: { kind: "browse", tab: "list" } as Screen, meta: output };
    case "saved":
      return { ...base, screen: { kind: "browse", tab: "saved" } as Screen, meta: output };
    default:
      return { ...base, screen: { kind: "error", message: "Ask me about this home in chat." } as Screen };
  }
}

/** widgetState is meant to stay small: keep only what the batch card renders. */
function slim(b: BatchOutput): BatchOutput {
  return { ...b, homes: b.homes.map((h) => ({ ...h, photos: h.photos.slice(0, 8) })) };
}

/** Tell ChatGPT how tall the inline card is, so it never clips or scrolls inside. */
function useIntrinsicHeight() {
  useEffect(() => {
    // Measure the content, not the document: the document is never shorter than the iframe,
    // so it would never let the card shrink (for example after closing the details view).
    const root = document.getElementById("root")!;
    const ro = new ResizeObserver(() => host.notifyHeight(Math.ceil(root.getBoundingClientRect().height)));
    ro.observe(root);
    return () => ro.disconnect();
  }, []);
}
