/**
 * Ratings: the check/cross state shared by every screen (batch tiles, list, saved, details).
 *
 * A tap shows the verdict right away and opens the feedback panel on that home. Done or Skip
 * sends one record_feedback call; the verdict counts either way. Tapping the same verdict again
 * clears it. The server's answer carries the updated learned strip, which App stores.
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
  finish(h: HomeCard, chips: string[], note: string): Promise<void>;
  remove(h: HomeCard): Promise<void>;
  isLocked(h: HomeCard): boolean;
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
  /** Homes whose round was already sent to the model; their buttons are read-only. */
  lockedIds: Set<string>;
  onChange(map: RatingMap): void;
  onServerState(s: StateUpdate): void;
  onError(message: string): void;
}

export function useRatingApi(o: Options): RatingApi {
  const [map, setMap] = useState<RatingMap>(o.initial);
  const [editing, setEditing] = useState<(Editing & { home: HomeCard; round?: number; before: LocalRating | null }) | null>(null);

  // Persist after every change (App writes it to widgetState).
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
    const send = async (h: HomeCard, verdict: Verdict | "clear", chips: string[], note: string | null, round?: number) => {
      const update = await callTool<StateUpdate>("record_feedback", {
        listing_id: h.listing_id,
        verdict,
        chips,
        ...(note ? { note } : {}),
        ...(round ? { round } : {}),
      });
      o.onServerState(update);
    };

    return {
      ratingOf,
      editing,
      chipOptions: o.chipOptions,
      isLocked: (h) => o.lockedIds.has(h.listing_id),

      tap(h, verdict, round) {
        const current = ratingOf(h);
        if (current?.verdict === verdict && editing?.id !== h.listing_id) {
          // Same verdict again: clear it.
          write(h.listing_id, null);
          send(h, "clear", [], null).catch((e) => {
            write(h.listing_id, current);
            o.onError(String(e.message ?? e));
          });
          return;
        }
        if (editing && editing.id !== h.listing_id) {
          // Moving on from another home's open panel counts as Skip there.
          const prev = editing;
          send(prev.home, prev.verdict, [], null, prev.round).catch((e) => o.onError(String(e.message ?? e)));
        }
        write(h.listing_id, { verdict, chips: [], note: null });
        const before = editing?.id === h.listing_id ? editing.before : current;
        setEditing({ id: h.listing_id, home: h, verdict, round, before });
      },

      async finish(h, chips, note) {
        if (!editing || editing.id !== h.listing_id) return;
        const { verdict, round, before } = editing;
        const r: LocalRating = { verdict, chips, note: note.trim() || null };
        write(h.listing_id, r);
        setEditing(null);
        try {
          await send(h, verdict, chips, r.note, round);
        } catch (e) {
          write(h.listing_id, before);
          o.onError(String((e as Error).message ?? e));
        }
      },

      async remove(h) {
        const before = ratingOf(h);
        write(h.listing_id, null);
        try {
          await send(h, "clear", [], null);
        } catch (e) {
          write(h.listing_id, before);
          o.onError(String((e as Error).message ?? e));
        }
      },
    };
  }, [map, editing, o.chipOptions, o.lockedIds]);
}
