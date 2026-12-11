/**
 * The inline batch card: learned strip, 3 homes (2 close + 1 stretch), and the footer with
 * "Show me a new batch" (primary) and "Just give me the full list" (secondary).
 *
 * "New batch" goes through the model on purpose: the widget writes the round's feedback in
 * plain words as a follow-up message, and the model calls next_batch (turning free-text notes
 * into rules). This card then shows "Feedback sent" and keeps its ratings.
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
  onRemovePill(id: string): void;
  onNextBatch(): void;
  onFullList(): void;
  onOpenSaved(): void;
  onOpenHome(h: HomeCard): void;
}

export function BatchCard(p: Props) {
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
        onRemove={p.onRemovePill}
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
