/**
 * Ratings: the check/cross state shared by every screen (batch tiles, list, saved, details).
 *
 * A tap saves the verdict at once (record_feedback, no chips), so it counts even if the user
 * never touches the feedback panel. Done sends it again with the chips and note; re-rating
 * replaces that home's earlier chip rules on the server, so the second call is safe. Skip just
 * closes the panel. Tapping the same verdict again clears it. Every server answer carries the
 * updated learned strip, which App stores.
 */
import { createContext } from "preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { HomeCard, StateUpdate, Verdict } from "./contract";
import { callTool } from "./host";

export interface LocalRating {
  verdict: Verdict;
  chips: string[];
  note: string | null;
}

/** Ratings changed in this widget, keyed by listing id. `null` = cleared here. */
export type RatingMap = Record<string, LocalRating | null>;

interface Editing {
  id: string;
  verdict: Verdict;
}

export interface RatingApi {
  ratingOf(h: HomeCard): LocalRating | null;
  editing: Editing | null;
  chipOptions: { like: string[]; pass: string[] };
  tap(h: HomeCard, verdict: Verdict, round?: number): void;
  /** Done: send chips and note. Empty chips and note just close the panel. */
  finish(h: HomeCard, chips: string[], note: string): void;
  /** Skip: close the panel; the verdict was already saved on tap. */
  close(): void;
  remove(h: HomeCard): void;
}

const Ctx = createContext<RatingApi | null>(null);
export const RatingProvider = Ctx.Provider;

export function useRatings(): RatingApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useRatings outside RatingProvider");
  return api;
}

interface Options {
  initial: RatingMap;
  chipOptions: { like: string[]; pass: string[] };
  onChange(map: RatingMap): void;
  onServerState(s: StateUpdate): void;
  onError(message: string): void;
}

export function useRatingApi(o: Options): RatingApi {
  const [map, setMap] = useState<RatingMap>(o.initial);
  const [editing, setEditing] = useState<(Editing & { round?: number }) | null>(null);
  // Answers can arrive out of order; only the newest one updates the learned strip.
  const seq = useRef(0);
  // Calls for one home go out in order, so a tap's save can't land after the chips that follow it.
  const chains = useRef(new Map<string, Promise<unknown>>());

  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else o.onChange(map);
  }, [map]);

  return useMemo<RatingApi>(() => {
    const ratingOf = (h: HomeCard): LocalRating | null => {
      if (h.listing_id in map) return map[h.listing_id];
      return h.rating ? { verdict: h.rating, chips: h.chips, note: h.note } : null;
    };
    const write = (id: string, r: LocalRating | null) => setMap((m) => ({ ...m, [id]: r }));

    /** Show `next` now, send it, and put `before` back if the server refuses. */
    const save = (h: HomeCard, next: LocalRating | null, before: LocalRating | null, round?: number) => {
      write(h.listing_id, next);
      const mine = ++seq.current;
      const args = {
        listing_id: h.listing_id,
        verdict: next ? next.verdict : "clear",
        chips: next?.chips ?? [],
        ...(next?.note ? { note: next.note } : {}),
        ...(round ? { round } : {}),
      };
      const prev = chains.current.get(h.listing_id) ?? Promise.resolve();
      const call = prev.catch(() => undefined).then(() => callTool<StateUpdate>("record_feedback", args));
      chains.current.set(h.listing_id, call);
      call
        .then((update) => {
          if (mine === seq.current) o.onServerState(update);
        })
        .catch((e) => {
          write(h.listing_id, before);
          o.onError(String((e as Error).message ?? e));
        });
    };

    return {
      ratingOf,
      editing,
      chipOptions: o.chipOptions,

      tap(h, verdict, round) {
        const current = ratingOf(h);
        if (current?.verdict === verdict) {
          // Same verdict again: undo it.
          setEditing(null);
          save(h, null, current);
          return;
        }
        save(h, { verdict, chips: [], note: null }, current, round);
        setEditing({ id: h.listing_id, verdict, round });
      },

      finish(h, chips, note) {
        if (!editing || editing.id !== h.listing_id) return;
        setEditing(null);
        const text = note.trim() || null;
        if (!chips.length && !text) return;
        save(h, { verdict: editing.verdict, chips, note: text }, ratingOf(h), editing.round);
      },

      close() {
        setEditing(null);
      },

      remove(h) {
        if (editing?.id === h.listing_id) setEditing(null);
        save(h, null, ratingOf(h));
      },
    };
  }, [map, editing, o.chipOptions]);
}
