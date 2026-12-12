# Tool contract (v2.0.0)

v2 replaces hard rules with soft weights: `learned` is now `Weight[]`, pills are keyed by feature id,
home cards carry `top_factors` and `under_contract`, and the form's notes reach the model before batch 1.

This is the stable interface between the MCP server and the widget. The widget reads
`window.openai.toolOutput` (the tool's `structuredContent`) and picks its screen from `view`.
Every payload carries `contract_version`. Additive changes bump the minor version;
renames or removals bump the major version and need a coordinated widget change.

Source of truth in code: `src/tools/present.ts` (shapes) and `src/tools/register.ts` (tools and schemas).

## Widget resource

| | |
|---|---|
| URI | `ui://widget/home-finder-<hash>.html`, where `<hash>` is the first 8 hex chars of the built HTML's SHA-256. ChatGPT caches templates by URI, so every new build gets a new URI. |
| MIME type | `text/html;profile=mcp-app` |
| File the server serves | `web/dist/home-finder.html` (one self-contained HTML file with inlined JS/CSS). Until it exists, a stub that dumps `toolOutput` is served. |
| CSP | `resourceDomains: ["https://cdn.repliers.io"]` for photos, `connectDomains: []`. The widget makes no network calls of its own; everything goes through tools. |
| Display modes | `inline` (form, batch) and `fullscreen` (list, saved). |

## Tools

| Tool | Called by | Renders (`view`) | Visibility |
|---|---|---|---|
| `show_search_form` | model | `form` | model |
| `start_search` | widget (form submit) | `batch` (round 1, in place; empty with `waiting_for_model` when `defer_batch`) | app only |
| `record_feedback` | widget | nothing (returns updated learned state) | app only |
| `next_batch` | model, after the widget's follow-up message | `batch` | model + app |
| `update_preferences` | model, or widget (× on a pill) | nothing (returns updated learned state) | model + app |
| `show_list` | model or widget | `list` | model + app |
| `show_saved` | model or widget | `saved` | model + app |
| `get_home_details` | model or widget (tile opened) | nothing (`details` data) | model + app |

`search_id` is optional everywhere: it defaults to the user's newest search. Users are kept apart by
`_meta["openai/subject"]`, which ChatGPT sends on every call; the widget doesn't need to pass it.

### Inputs

```ts
Criteria = {
  price_min?: number | null, price_max?: number | null,        // USD
  regions?: ("central"|"north"|"east"|"south"|"west")[],       // default all 5, min 1
  beds_min?: number | null, baths_min?: number | null,
  home_types?: ("house"|"townhome"|"condo")[],                  // default all 3
  notes?: string | null                                         // the free-text box
}

WeightChange = {                    // soft preference change; never filters a home out
  feature: FeatureId | `neighborhood:${string}`,   // ids listed in the tool schema and in src/types.ts FEATURE_IDS
  delta: number,                    // -1..1: 0.25 mild, 0.5 normal (= one chip), 1.0 strong; + = prefer more/higher/yes
  reason: string                    // <= 120 chars, shown in "What I've learned"
}

show_search_form   { prefill?: Criteria }
start_search       { criteria: Criteria, defer_batch?: boolean /* true when the text box has text */ }
record_feedback    { search_id?, listing_id, round?, verdict: "like"|"pass"|"clear", chips?: string[], note?: string }
next_batch         { search_id?, weight_changes?: WeightChange[] }
update_preferences { search_id?, weight_changes?: WeightChange[], reset?: string[] /* feature ids: the × on a pill */, criteria?: Criteria /* partial, merges */ }
show_list          { search_id?, sort?: "best"|"price_asc"|"price_desc"|"newest" (default best), page?: number (default 1, 24/page) }
show_saved         { search_id? }
get_home_details   { listing_id, search_id? }
```

`chips` must come from the list for that verdict (`chip_options.like` or `chip_options.pass`);
anything else is rejected. Each chip adds fixed weight changes (0.5 on its main feature, 0.25 on related ones);
a like or pass with no chips adds slight ±0.15 nudges. Re-rating a home replaces its earlier changes, and `clear` removes them.
Weights are clamped to ±3 with diminishing returns near the cap.

## Output shapes (`structuredContent`)

### Common fields (every view except `details`)

```ts
{
  contract_version: "1.0.0",
  view: "form" | "batch" | "list" | "saved",
  search_id: string | null,            // null on the form before the first search
  round: number,                       // 0 before the first batch
  criteria: Criteria,                  // with defaults filled in
  learned: Weight[],                   // every non-zero weight, largest |weight| first (fullscreen rail)
  pills: Pill[],                       // up to 6, largest |weight| first, for the inline strip
  learned_summary: string,             // one sentence; "" when nothing learned
  saved_count: number,
  chip_options: { like: string[], pass: string[] }
}

Weight = {
  feature: string,                     // feature id or "neighborhood:<Name>"; pass to update_preferences.reset
  label: string,                       // "Kitchen quality", "Mueller"
  weight: number,                      // -3..3
  direction: "more" | "less",
  strength: "slight" | "strong" | "very strong",   // |w| < 0.75, < 1.75, else
  reasons: string[]                    // newest first, up to 3: "Great kitchen on 4408 Scottsdale Rd"
}

Pill = { id: string /* feature id, pass to update_preferences.reset */, label: string /* "+ Updated kitchens" | "− Older homes" */,
         weight: number, strength: Weight["strength"] }
```

### HomeCard

```ts
HomeCard = {
  listing_id: string, address: string, neighborhood: string | null,
  region: "central"|"north"|"east"|"south"|"west" | null, lat: number | null, lng: number | null,
  price: number, beds: number | null, baths: number | null, sqft: number | null,
  year_built: number | null, lot_acres: number | null, home_type: "house"|"townhome"|"condo" | null,
  list_date: string | null, days_on_market: number | null,
  photos: { url: string /* https://cdn.repliers.io/... */, room: string | null /* "kitchen", "front of structure"... */ }[],
  quality: { kitchen, bathroom, bedroom, living, dining, exterior, overall: number | null },   // 0-6
  description: string,                 // "SAMPLE DATA" stripped, cut to 300 chars (full in details)
  slot: "close" | "stretch" | null,    // batch only
  stretch_reason: string | null,       // "Stretch: $35k over your max, but built 2016" | "Also worth a look" | "Almost: …"
  why: string | null,                  // "Why this one" line (batch and list)
  top_factors: { feature: string, label: string /* "built 2016" */, contribution: number }[],  // up to 3, best first
  under_contract: boolean,             // never in batches; badge it in the list
  rating: "like" | "pass" | null, chips: string[], note: string | null, rated_round: number | null,
  badge: "saved" | "passed" | "seen" | null
}
```

### `view: "form"` (show_search_form; also start_search on error)

```ts
Common & {
  map: { viewBox: [minLng, minLat, maxLng, maxLat],
         regions: { id, label, polygon: [lng, lat][], centroid: [lng, lat] }[] },
  price_bounds: { min: 200000, max: 2000000, step: 25000 },
  notes_hint: string,
  previous_search_id: string | null,
  error: string | null                 // "Couldn't reach listings, try again."
}
```

Draw the map by projecting `[lng, lat]` into the `viewBox` (flip latitude for SVG y).

### `view: "batch"` (start_search, next_batch)

```ts
Common & {
  homes: HomeCard[],                   // 3: close, close, stretch (in that order)
  pool_remaining: number,              // unseen homes inside the hard criteria
  running_low: boolean,
  low_pool_message: string | null,     // "Only 4 new homes left in your criteria. Widen your search?"
  notes: string | null,                // the form's free text
  waiting_for_model?: true             // start_search with defer_batch: no homes yet, batch 1 comes from next_batch
}
```

`record_feedback` and `update_preferences` return the common fields with `view: "batch"` plus
`ok: true` (and `home: HomeCard` for feedback, `criteria_changed: boolean` for preferences),
so the widget can refresh its strip without re-rendering the homes on screen.

### `view: "list"` (show_list)

```ts
Common & {
  homes: (HomeCard & { score: number })[],   // every home inside the hard criteria, under-contract and seen homes included
  sort: "best" | "price_asc" | "price_desc" | "newest",
  page: number, page_size: 24, total: number, has_more: boolean
}
```

### `view: "saved"` (show_saved)

```ts
Common & { homes: HomeCard[] }         // liked homes, newest rating first, with chips, note and rated_round
```

### `view: "details"` (get_home_details)

```ts
{ contract_version, view: "details",
  home: HomeCard & { description /* full */, property_type_label: string | null,
                     facts: { has_pool, garage_spaces, hoa_fee_monthly, flooring, heating, cooling,
                              appliances, view, roof, foundation, lot_sqft, lot_features, ... },
                     attrs: ListingAttrs,                     // raw scoring attributes (flags, half baths, stories...)
                     features: Record<FeatureId, number> } }  // standardized 0..1 values (missing = unknown)
```

### Errors

A failed call sets `isError: true` and returns `{ view, error: string }` (plus the form fields for `start_search`).
Provider failures always say "Couldn't reach listings, try again."

## Widget flow

1. `show_search_form` renders the form. On submit with an empty text box, `callTool("start_search", { criteria })` and
   render the batch in place. With text in the box, `callTool("start_search", { criteria, defer_batch: true })`
   (criteria saved exactly, pool fetched, `homes: []`, `waiting_for_model: true`), show a "Reading your notes…" state,
   then `sendFollowUpMessage` with e.g. `Find homes. My notes: "home office, big trees".` The model calls
   `next_batch` with starting weights, and batch 1 appears as a new card.
2. Each check or cross: `callTool("record_feedback", …)` right away (no model turn). Keep ratings in `setWidgetState` so they survive reload.
3. "Show me a new batch": `sendFollowUpMessage` with the round in plain words, e.g.
   `Round 1: Liked 1204 Elm St (Great kitchen; "love the light"). Passed on 88 Oak Ln (Too old). Show me the next batch.`
   The model calls `next_batch` (adding weight changes from the notes) and a new card appears. Mark the old card "Feedback sent".
4. × on a pill: `callTool("update_preferences", { reset: [pill.id] })`.
5. "Just give me the full list": `requestDisplayMode("fullscreen")` then `callTool("show_list", { sort: "best", page: 1 })`. Load more = next `page`.
6. Saved homes tab: `callTool("show_saved")`. Tile opened: `callTool("get_home_details", { listing_id })`.
