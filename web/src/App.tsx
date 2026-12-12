/**
 * App shell: picks the screen from the tool output's `view`, owns the shared state
 * (latest learned preferences, ratings, the batch on this card) and persists what must
 * survive a reload in widgetState.
 *
 *   form ──start_search──► batch ──"new batch" (follow-up message)──► model calls next_batch
 *     │                      │                                         (a new card appears)
 *     └─ with notes: start_search { defer_batch } ──► "Reading your notes…" ──notes (follow-up)──►
 *                                                   model calls next_batch (batch 1 on a new card)
 *                            └──"full list" / "saved"──► browse (fullscreen) ──back──► batch
 *   Any tile ──► details (in place, with Back)
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { BatchOutput, Common, Criteria, FormOutput, HomeCard, ListOutput, MapData, SavedOutput, StateUpdate, ToolOutput } from "./contract";
import { isError, SUPPORTED_MAJOR } from "./contract";
import { callTool, host, useHostGlobal } from "./host";
import { RatingProvider, useRatingApi, type RatingMap } from "./ratings";
import { BatchCard } from "./components/BatchCard";
import { notesMessage, roundMessage } from "./followup";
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
  /** This round's feedback (or, on a waiting card, the form's notes) went to the model. */
  sent: boolean;
  /** Latest learned strip and criteria, so a reload doesn't show an older strip. */
  meta: Common | null;
}

type Screen = { kind: "form"; editing: boolean; from?: Tab } | { kind: "batch" } | { kind: "browse"; tab: Tab } | { kind: "error"; message: string };

export function App() {
  const live = useHostGlobal("toolOutput") ?? null;
  // A card belongs to one tool call. Keep the first output it gets and ignore later changes,
  // so a host that also mirrors widget-initiated calls into toolOutput can't reset the screen.
  const [output, setOutput] = useState<ToolOutput | null>(live);
  useEffect(() => {
    if (!output && live) setOutput(live);
  }, [live]);
  const theme = useHostGlobal("theme") ?? "light";
  const displayMode = useHostGlobal("displayMode") ?? "inline";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useIntrinsicHeight();

  if (!output) return <Loading />;
  return <Card output={output} fullscreen={displayMode === "fullscreen"} />;
}

function Card({ output, fullscreen }: { output: ToolOutput; fullscreen: boolean }) {
  const persisted = useRef<Persisted>(loadPersisted()).current;
  const initial = useMemo(() => initialState(output, persisted), []);

  const [screen, setScreen] = useState<Screen>(initial.screen);
  const [form, setForm] = useState<FormOutput | null>(initial.form);
  const [batch, setBatch] = useState<BatchOutput | null>(initial.batch);
  const [meta, setMetaState] = useState<Common | null>(initial.meta);
  const [sent, setSent] = useState(persisted.sent);
  const [details, setDetails] = useState<HomeCard | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(initial.formError);
  const [toast, setToast] = useState<string | null>(null);
  const [listKey, setListKey] = useState(0);
  // A batch card opened by next_batch (not flipped in place from the form) means the search was
  // started with defer_batch, so the model already has the form's notes: round 1 needn't repeat them.
  const notesSentAtStart = output.view === "batch";

  const state = useRef<Persisted>({ ...persisted, batch: initial.persistBatch });
  const persist = (patch: Partial<Persisted>) => {
    state.current = { ...state.current, ...patch };
    host.setWidgetState(state.current);
  };
  const setMeta = (m: Common) => {
    setMetaState(m);
    persist({ meta: slimMeta(m) });
  };

  const showError = (message: string) => {
    setToast(message);
    setTimeout(() => setToast((t) => (t === message ? null : t)), 4000);
  };

  const ratings = useRatingApi({
    initial: persisted.ratings,
    chipOptions: meta?.chip_options ?? { like: [], pass: [] },
    onChange: (map) => persist({ ratings: map }),
    onServerState: (s: StateUpdate) => setMeta(s),
    onError: showError,
  });

  // A list or saved card opened by the model asks for fullscreen right away.
  useEffect(() => {
    if (initial.screen.kind === "browse" && !fullscreen) void host.requestDisplayMode("fullscreen");
  }, []);

  // If the user leaves fullscreen with ChatGPT's own controls, go back to this card's round.
  useEffect(() => {
    if (!fullscreen && screen.kind === "browse" && batch) {
      setDetails(null);
      setScreen({ kind: "batch" });
    }
  }, [fullscreen]);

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

  /** Hand the form's notes to the model; it calls next_batch and batch 1 appears as a new card. */
  const sendNotes = async (notes: string) => {
    setSending(true);
    try {
      await host.sendFollowUp(notesMessage(notes));
      setSent(true);
      persist({ sent: true });
    } catch (e) {
      showError(String((e as Error).message ?? e));
    } finally {
      setSending(false);
    }
  };

  const startSearch = async (criteria: Criteria) => {
    const notes = criteria.notes?.trim() ?? "";
    setSubmitting(true);
    setFormError(null);
    let out: BatchOutput;
    try {
      // With notes, the model reads them first (starting weights), so batch 1 comes from next_batch.
      out = await callTool<BatchOutput>("start_search", notes ? { criteria, defer_batch: true } : { criteria });
    } catch (e) {
      setFormError(String((e as Error).message ?? e));
      setSubmitting(false);
      return;
    }
    const waiting = !!out.waiting_for_model;
    setBatch(out);
    setMeta(out);
    setSent(false);
    if (waiting) setSending(true); // show "Reading your notes…" right away, not the retry state
    setScreen({ kind: "batch" });
    persist({ batch: slim(out), sent: false });
    setSubmitting(false);
    // An older server may ignore defer_batch and return homes: then this is batch 1 as usual,
    // and the round 1 message carries the notes instead.
    if (waiting) await sendNotes(notes);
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

  /** × on a pill or rail weight: that feature's weight goes back to zero. */
  const resetWeight = async (id: string) => {
    setBusy((b) => new Set(b).add(id));
    try {
      setMeta(await callTool<StateUpdate>("update_preferences", { reset: [id] }));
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
    ratings.close();
    setSending(true);
    try {
      await host.sendFollowUp(roundMessage(batch, ratings.ratingOf, notesSentAtStart));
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
        onCancel={screen.editing ? () => setScreen({ kind: "browse", tab: screen.from ?? "list" }) : undefined}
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
        onResetPill={resetWeight}
        onNextBatch={nextBatch}
        onSendNotes={() => void sendNotes(batch.notes ?? meta.criteria.notes ?? "")}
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
        busyWeights={busy}
        onTab={(tab) => setScreen({ kind: "browse", tab })}
        onServerState={setMeta}
        onResetWeight={resetWeight}
        onEditCriteria={() => {
          setFormError(null);
          setScreen({ kind: "form", editing: true, from: screen.tab });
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

function loadPersisted(): Persisted {
  const s = host.initialWidgetState<Persisted>();
  return s?.v === 1 ? { ...s, meta: s.meta ?? null } : { v: 1, batch: null, ratings: {}, sent: false, meta: null };
}

interface InitialState {
  screen: Screen;
  form: FormOutput | null;
  batch: BatchOutput | null;
  meta: Common | null;
  formError: string | null;
  /** Batch to keep in widgetState (only a form that flipped to batch 1 needs it). */
  persistBatch: BatchOutput | null;
}

function initialState(output: ToolOutput, persisted: Persisted): InitialState {
  const version = "contract_version" in output ? output.contract_version : null;
  if (version && Number(version.split(".")[0]) !== SUPPORTED_MAJOR) {
    console.warn(`[home-finder] tool contract ${version}, widget supports ${SUPPORTED_MAJOR}.x`);
  }
  const s: InitialState = { screen: { kind: "batch" }, form: null, batch: null, meta: null, formError: null, persistBatch: persisted.batch };

  if (isError(output)) {
    // start_search errors come back as the form (with its fields) plus `error`.
    if (output.view !== "form") return { ...s, screen: { kind: "error", message: output.error } };
    return { ...s, screen: { kind: "form", editing: false }, form: output as unknown as FormOutput, formError: output.error };
  }

  switch (output.view) {
    case "form":
      if (persisted.batch) {
        // A form that already flipped to batch 1 comes back as that batch after a reload.
        s.form = output;
        s.batch = persisted.batch;
        s.meta = persisted.batch;
      } else {
        Object.assign(s, { screen: { kind: "form", editing: false }, form: output, meta: output, formError: output.error ?? null });
      }
      break;
    case "batch":
      Object.assign(s, { batch: output, meta: output });
      break;
    case "list":
    case "saved":
      Object.assign(s, { screen: { kind: "browse", tab: output.view }, meta: output });
      break;
    default:
      return { ...s, screen: { kind: "error", message: "Ask me about this home in chat." } };
  }
  // The learned strip may have moved on since this card's tool result; prefer the saved copy.
  if (persisted.meta && s.meta) s.meta = persisted.meta;
  return s;
}

/** The learned strip, criteria and counts: everything but the homes. */
function slimMeta(m: Common): Common {
  const { contract_version, view, search_id, round, criteria, learned, pills, learned_summary, saved_count, chip_options } = m;
  return { contract_version, view, search_id, round, criteria, learned, pills, learned_summary, saved_count, chip_options };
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
