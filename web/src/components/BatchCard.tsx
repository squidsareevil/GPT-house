/**
 * The inline batch card: learned strip, 3 homes (2 close + 1 stretch), and the footer with
 * "Show me a new batch" (primary) and "Just give me the full list" (secondary).
 *
 * "New batch" goes through the model on purpose: the widget writes the round's feedback in
 * plain words as a follow-up message, and the model calls next_batch (turning free-text notes
 * into weight changes). This card then shows "Feedback sent" and keeps its ratings.
 *
 * A search started with notes comes back empty (`waiting_for_model`): this card shows
 * "Reading your notes…" while the notes go to the model, and batch 1 arrives as a new card.
 */
import { useState } from "preact/hooks";
import type { BatchOutput, Common, HomeCard } from "../contract";
import { useRatings } from "../ratings";
import { HomeTile } from "./HomeTile";
import { List, Refresh } from "./Icons";
import { LearnedStrip } from "./LearnedStrip";

interface Props {
  batch: BatchOutput;
  meta: Common;
  sent: boolean;
  sending: boolean;
  busyPills: Set<string>;
  onResetPill(id: string): void;
  onNextBatch(): void;
  /** Waiting card only: (re)send the form's notes to the model. */
  onSendNotes(): void;
  onFullList(): void;
  onOpenSaved(): void;
  onOpenHome(h: HomeCard): void;
}

export function BatchCard(p: Props) {
  if (p.batch.waiting_for_model) return <WaitingCard {...p} />;
  return <RoundCard {...p} />;
}

function WaitingCard(p: Props) {
  const notes = p.batch.notes ?? p.meta.criteria.notes ?? "";
  const failed = !p.sent && !p.sending;
  return (
    <div class="card batch waiting" aria-busy={!failed}>
      <div class="waiting__head" role="status">
        {!failed && <span class="waiting__spin" aria-hidden />}
        <span class="waiting__title">{failed ? "Your notes haven't been sent yet" : "Reading your notes…"}</span>
      </div>
      {notes && <p class="waiting__notes">"{notes}"</p>}
      <p class="muted waiting__sub">
        {failed
          ? "Send them and I'll use them to pick your first homes."
          : `I'll weigh these alongside your basics. Your first 3 homes will show up in the next message (${p.batch.pool_remaining} homes fit your basics).`}
      </p>
      <footer class="batch__foot">
        <span class="batch__round">Round 1</span>
        <div class="batch__actions">
          <button type="button" class="btn btn--secondary" onClick={p.onFullList}>
            <List /> Just give me the full list
          </button>
          {failed && (
            <button type="button" class="btn btn--primary btn--lg" onClick={p.onSendNotes}>
              Send my notes
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

function RoundCard(p: Props) {
  const r = useRatings();
  const [nudge, setNudge] = useState(false);
  const ratedCount = p.batch.homes.filter((h) => r.ratingOf(h)).length;

  const next = () => {
    if (ratedCount === 0 && !nudge) {
      setNudge(true);
      return;
    }
    setNudge(false);
    p.onNextBatch();
  };

  return (
    <div class="card batch">
      <LearnedStrip
        pills={p.meta.pills}
        summary={p.meta.learned_summary}
        total={p.meta.learned.length}
        savedCount={p.meta.saved_count}
        busyIds={p.busyPills}
        onReset={p.onResetPill}
        onOpenSaved={p.onOpenSaved}
      />

      {p.batch.running_low && p.batch.low_pool_message && (
        <div class="banner banner--info" role="status">
          {p.batch.low_pool_message} <span class="muted">Tell me in chat, e.g. "add South Austin" or "raise my max to 700k".</span>
        </div>
      )}

      <div class="tiles">
        {p.batch.homes.map((h) => (
          <HomeTile key={h.listing_id} home={h} round={p.batch.round} variant="batch" locked={p.sent} onOpen={p.onOpenHome} />
        ))}
      </div>

      {nudge && !p.sent && (
        <div class="banner banner--nudge" role="status">
          <span>Rating even one home helps me pick better next round.</span>
          <span class="banner__actions">
            <button type="button" class="btn btn--ghost btn--sm" onClick={() => setNudge(false)}>
              Rate first
            </button>
            <button type="button" class="btn btn--soft btn--sm" onClick={next}>
              Skip, show more
            </button>
          </span>
        </div>
      )}

      <p class="batch__tip">Tip: rate each home and keep going batch by batch. Your feedback is how we learn your taste.</p>

      <footer class="batch__foot">
        <span class="batch__round">Round {p.batch.round}</span>
        <div class="batch__actions">
          <button type="button" class="btn btn--secondary" onClick={p.onFullList}>
            <List /> Just give me the full list
          </button>
          {p.sent ? (
            <span class="sent" role="status">
              Feedback sent
            </span>
          ) : (
            <button type="button" class="btn btn--primary btn--lg" onClick={next} disabled={p.sending}>
              <Refresh /> {p.sending ? "Sending…" : "Show me a new batch"}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
