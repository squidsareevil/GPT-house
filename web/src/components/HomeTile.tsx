/**
 * One home: photos, price and facts, the Close match / Stretch tag (Under contract in the list),
 * "Why this one", and check / cross. Clicking the tile opens details; for keyboard and screen readers
 * the address is the real button, so no control is nested inside another.
 */
import type { HomeCard } from "../contract";
import { money, placeLine, specLine } from "../format";
import { useRatings } from "../ratings";
import { FeedbackPanel } from "./FeedbackPanel";
import { Check, Cross } from "./Icons";
import { PhotoCarousel } from "./PhotoCarousel";

interface Props {
  home: HomeCard;
  round?: number;
  /** Batch tiles show the slot tag and reason; list tiles show a badge. */
  variant: "batch" | "list" | "saved";
  /** Batch already sent to the model: ratings are read-only on this card. */
  locked?: boolean;
  onOpen(home: HomeCard): void;
  children?: preact.ComponentChildren;
}

export function HomeTile({ home, round, variant, locked = false, onOpen, children }: Props) {
  const r = useRatings();
  const rating = r.ratingOf(home);
  const editing = r.editing?.id === home.listing_id;
  const state = rating?.verdict === "like" ? "liked" : rating?.verdict === "pass" ? "passed" : "unrated";

  return (
    <article
      class={`tile tile--${state} ${editing ? "tile--editing" : ""}`}
      aria-label={`${home.address}, ${money(home.price)}`}
    >
      {/* Mouse shortcut only; keyboard users get the address button below. */}
      <div class="tile__open" onClick={() => onOpen(home)}>
        <div class="tile__media">
          <PhotoCarousel photos={home.photos} alt={home.address} />
          <Tag home={home} variant={variant} state={state} />
          {variant !== "batch" && home.under_contract && <span class="tag tag--contract">Under contract</span>}
        </div>
        <div class="tile__body">
          <div class="tile__price">{money(home.price)}</div>
          <div class="tile__spec">{specLine(home)}</div>
          <button
            type="button"
            class="tile__addr"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(home);
            }}
          >
            {home.address}
          </button>
          <div class="tile__place">{placeLine(home)}</div>
          {variant === "batch" && home.slot === "stretch" && home.stretch_reason && !isWorthALook(home) && (
            <p class="tile__stretch">{home.stretch_reason}</p>
          )}
          {variant === "batch" && home.slot === "close" && home.stretch_reason && (
            <p class="tile__stretch tile__stretch--almost">{home.stretch_reason}</p>
          )}
          {variant !== "saved" && home.why && <p class="tile__why">{home.why}</p>}
        </div>
      </div>
      {children && <div class="tile__extra">{children}</div>}
      <VerdictButtons home={home} round={round} locked={locked} />
      {editing && <FeedbackPanel home={home} />}
    </article>
  );
}

export function VerdictButtons({ home, round, locked = false }: { home: HomeCard; round?: number; locked?: boolean }) {
  const r = useRatings();
  const verdict = r.ratingOf(home)?.verdict ?? null;
  return (
    <div class="verdict" role="group" aria-label="Rate this home">
      <button
        type="button"
        class={`verdict__btn verdict__btn--pass ${verdict === "pass" ? "is-on" : ""}`}
        aria-pressed={verdict === "pass"}
        aria-label={verdict === "pass" ? "Passed. Tap to undo" : "Pass on this home"}
        disabled={locked}
        onClick={() => r.tap(home, "pass", round)}
      >
        <Cross /> <span>{verdict === "pass" ? "Passed" : "Pass"}</span>
      </button>
      <button
        type="button"
        class={`verdict__btn verdict__btn--like ${verdict === "like" ? "is-on" : ""}`}
        aria-pressed={verdict === "like"}
        aria-label={verdict === "like" ? "Saved. Tap to undo" : "Like and save this home"}
        disabled={locked}
        onClick={() => r.tap(home, "like", round)}
      >
        <Check /> <span>{verdict === "like" ? "Saved" : "Like"}</span>
      </button>
    </div>
  );
}

function Tag({ home, variant, state }: { home: HomeCard; variant: Props["variant"]; state: string }) {
  if (variant === "batch") {
    if (home.slot === "stretch") return <span class="tag tag--stretch">{isWorthALook(home) ? "Worth a look" : "Stretch"}</span>;
    if (home.slot === "close") return <span class="tag tag--close">{home.stretch_reason ? "Almost" : "Close match"}</span>;
    return null;
  }
  if (state === "liked") return <span class="tag tag--saved">Saved</span>;
  if (state === "passed") return <span class="tag tag--passed">Passed</span>;
  if (home.badge === "seen") return <span class="tag tag--seen">Seen</span>;
  return null;
}

/** The stretch slot filled with an in-criteria home rather than one that bends a criterion. */
const isWorthALook = (h: HomeCard) => /^also worth a look\.?$/i.test(h.stretch_reason?.trim() ?? "");
