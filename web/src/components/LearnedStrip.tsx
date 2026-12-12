/**
 * "What I've learned": the inline strip at the top of each batch card.
 * Up to 6 pills, largest weight first, each with a small strength meter (1-3 dots).
 * × resets that feature's weight to zero (update_preferences { reset: [id] }).
 */
import type { Pill } from "../contract";
import { pillParts, strengthLevel } from "../format";
import { Cross, Heart, Sparkle } from "./Icons";

interface Props {
  pills: Pill[];
  summary: string;
  total: number;
  savedCount: number;
  busyIds: Set<string>;
  onReset(id: string): void;
  onOpenSaved(): void;
}

export function LearnedStrip({ pills, summary, total, savedCount, busyIds, onReset, onOpenSaved }: Props) {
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
            {pills.map((p) => {
              const { sign, text, tone } = pillParts(p);
              return (
                <li key={p.id} class={`pill pill--${tone} ${busyIds.has(p.id) ? "is-busy" : ""}`} title={`${text} (${p.strength})`}>
                  <span class="pill__sign" aria-hidden>
                    {sign}
                  </span>
                  <span>{text}</span>
                  <Strength level={strengthLevel(p.strength)} label={p.strength} />
                  <button type="button" class="pill__x" aria-label={`Forget "${text}"`} onClick={() => onReset(p.id)}>
                    <Cross width={12} height={12} />
                  </button>
                </li>
              );
            })}
            {total > pills.length && <li class="pill pill--more">+{total - pills.length} more</li>}
          </ul>
          {summary && summary !== "Nothing learned yet." && <p class="learned__summary">{summary}</p>}
        </>
      )}
    </section>
  );
}

/** Three small dots, `level` of them filled. */
export function Strength({ level, label }: { level: 1 | 2 | 3; label: string }) {
  return (
    <span class="strength" role="img" aria-label={label}>
      {[1, 2, 3].map((i) => (
        <span key={i} class={i <= level ? "strength__dot is-on" : "strength__dot"} />
      ))}
    </span>
  );
}
