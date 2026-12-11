/**
 * The small feedback "popup" that opens on a home after a check or cross.
 * It sits on top of the home it is about (not a page-level modal), so it is always
 * where the user tapped, even inside a tall inline card.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { HomeCard } from "../contract";
import { useRatings } from "../ratings";

export function FeedbackPanel({ home }: { home: HomeCard }) {
  const r = useRatings();
  const verdict = r.editing!.verdict;
  const options = verdict === "like" ? r.chipOptions.like : r.chipOptions.pass;
  const [chips, setChips] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // Fresh panel per verdict.
  useEffect(() => {
    setChips([]);
    root.current?.querySelector<HTMLButtonElement>(".chip")?.focus({ preventScroll: true });
  }, [verdict]);

  const toggle = (c: string) => setChips((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const done = () => void r.finish(home, chips, note);
  const skip = () => void r.finish(home, [], "");

  return (
    <div
      class={`feedback feedback--${verdict}`}
      ref={root}
      role="dialog"
      aria-label={verdict === "like" ? "What did you like?" : "What didn't work?"}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") skip();
      }}
    >
      <p class="feedback__title">{verdict === "like" ? "Saved. What did you like?" : "Passed. What didn't work?"}</p>
      <div class="feedback__chips">
        {options.map((c) => (
          <button type="button" key={c} class={`chip ${chips.includes(c) ? "chip--on" : ""}`} aria-pressed={chips.includes(c)} onClick={() => toggle(c)}>
            {c}
          </button>
        ))}
      </div>
      <input
        class="feedback__note"
        type="text"
        maxLength={200}
        placeholder={verdict === "like" ? "Anything else? (optional)" : "What would be better? (optional)"}
        value={note}
        onInput={(e) => setNote(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") done();
        }}
      />
      <div class="feedback__actions">
        <button type="button" class="btn btn--ghost btn--sm" onClick={skip}>
          Skip
        </button>
        <button type="button" class="btn btn--primary btn--sm" onClick={done}>
          Done
        </button>
      </div>
    </div>
  );
}
