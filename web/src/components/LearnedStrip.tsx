/**
 * "What I've learned": the inline strip at the top of each batch card.
 * Up to 6 pills, newest first; × removes the rule (update_preferences).
 */
import type { Pill } from "../contract";
import { Cross, Heart, Sparkle } from "./Icons";

interface Props {
  pills: Pill[];
  summary: string;
  total: number;
  savedCount: number;
  busyIds: Set<string>;
  onRemove(id: string): void;
  onOpenSaved(): void;
}

export function LearnedStrip({ pills, summary, total, savedCount, busyIds, onRemove, onOpenSaved }: Props) {
  const empty = pills.length === 0;
  return (
    <section class="learned" aria-label="What I've learned">
      <div class="learned__head">
        <span class="learned__title">
          <Sparkle /> What I've learned
        </span>
        {savedCount > 0 && (
          <button type="button" class="link learned__saved" onClick={onOpenSaved}>
            <Heart /> {savedCount} saved
          </button>
        )}
      </div>
      {empty ? (
        <p class="learned__empty">Rate these and I'll learn what you like.</p>
      ) : (
        <>
          <ul class="pills">
            {pills.map((p) => (
              <li key={p.id} class={`pill pill--${p.tone ?? p.kind} ${busyIds.has(p.id) ? "is-busy" : ""}`}>
                <span class="pill__sign" aria-hidden>
                  {p.kind === "note" ? "✎" : p.tone === "pass" ? "−" : "+"}
                </span>
                <span>{p.label}</span>
                <button type="button" class="pill__x" aria-label={`Forget "${p.label}"`} onClick={() => onRemove(p.id)}>
                  <Cross width={12} height={12} />
                </button>
              </li>
            ))}
            {total > pills.length && <li class="pill pill--more">+{total - pills.length} more</li>}
          </ul>
          {summary && summary !== "Nothing learned yet." && <p class="learned__summary">{summary}</p>}
        </>
      )}
    </section>
  );
}
