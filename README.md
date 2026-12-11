# Austin home finder (ChatGPT app)

A ChatGPT app, built on the Apps SDK (an MCP server plus an inline widget), that acts like a realtor for
Austin homes for sale. The user fills in a short form, then rates rounds of 3 homes (2 close matches and
1 labeled stretch). Every chip or note becomes a rule right away, and later rounds respect it.

Data comes from the Repliers free Preview API: monthly sample listings adapted from real MLS data.

- Product spec: Claude Doc "Austin home finder: product spec (POC)"
- Widget/server interface: [docs/tool-contract.md](docs/tool-contract.md)

## Run it locally with ChatGPT

Requirements: Node 20+, a Repliers API key (free Preview plan), ngrok (or cloudflared), and a ChatGPT
account. There is no developer mode toggle to turn on: custom MCP servers are added from Plugins
(this worked on a Free account in December 2026).

```bash
npm install
cp .env.example .env          # then set REPLIERS_API_KEY
npm start                     # builds the widget, then serves MCP on http://localhost:3000/mcp
```

Check it's up: `curl localhost:3000/health` should show `"repliers_key_set": true` and `"widget": "built"`.

In a second terminal, open a tunnel and note the HTTPS host:

```bash
ngrok http 3000               # e.g. https://abc123.ngrok-free.app
```

Put that host (without `https://`) in `.env` as `PUBLIC_HOST=abc123.ngrok-free.app` and restart `npm start`,
so the widget's domain metadata points at it. Then in ChatGPT:

1. Go to Plugins (chatgpt.com/plugins), select **+**, then **Add custom MCP server**.
2. Name it "Austin home finder". Under Connection, enter `https://abc123.ngrok-free.app/mcp` as the Server URL.
3. Choose **No authentication**, accept the warning, and select **Create as a plugin**. You should see 8 tools.
4. In a new chat, type `$` and pick the plugin, then ask, e.g. "help me find a house in Austin, 3 beds under 600k".

Then try the flow: fill in the form and tap **Find homes**, rate homes with ✓ / ✕ (add chips or a note,
or Skip), tap **Show me a new batch**, open a tile for details, and try **Just give me the full list**
for the fullscreen list and saved homes. You can also type things like "actually I don't care about a
yard" or "show my saved homes" at any time.

After changing tool names, descriptions or schemas, restart the server, then in ChatGPT go to
Settings > Plugins, open the plugin, select **Refresh tools**, and start a new chat. ChatGPT caches the
widget HTML too: after a widget change, restart `npm start` (it rebuilds), select **Refresh tools**, and
start a new chat. ChatGPT's menu names move around; if these differ, follow
[Connect from ChatGPT](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt).

Free ngrok URLs change on every restart, so update the plugin's Server URL and `PUBLIC_HOST` when it does.

### If ChatGPT says "Couldn't open …"

Hover the ⓘ next to the error in the widget panel to see ChatGPT's reason. "This app timed out" with
"didn't finish initializing within 5 seconds" means the widget never completed the MCP Apps handshake
(`ui/initialize`, then `ui/notifications/initialized`). `web/src/host.ts` does that on load, so if you
see it, ChatGPT is still serving an older widget: select **Refresh tools** and start a new chat.

1. Watch the `npm start` terminal. Every request ChatGPT makes prints a line such as
   `[mcp] resources/read ui://widget/home-finder.html -> 200 (4 ms, 65 KB)`. No lines at all means
   ChatGPT isn't reaching this server.
2. Open ngrok's inspector at http://localhost:4040 to see each request and response. Check that the
   plugin's Server URL matches the current ngrok URL (it changes on every ngrok restart).
3. `curl localhost:3000/health` should say `"widget": "built"`.
4. In ChatGPT, go to Settings > Plugins, open the plugin and select **Refresh tools**, then start a new chat (old chats keep the old widget).
5. Still failing: open the browser's DevTools on chatgpt.com. The Console shows widget errors (pick the
   sandbox iframe in the context menu) and the Network tab shows a failed template fetch.

### Try the widget without ChatGPT

```bash
npm run dev:widget                          # http://localhost:5173, no API key needed
npm run dev:widget -- --live                # same, against Repliers (needs REPLIERS_API_KEY)
npm run watch:widget                        # optional, in a second terminal: rebuild on save, then reload the page
```

This opens a fake ChatGPT conversation that runs the real tools over 160 synthetic Austin homes with
drawn photos. It mimics `window.openai`: follow-up messages go to a tiny "model" that calls
`next_batch`, `show_saved` or `show_list`, fullscreen works, and there are light/dark and
desktop/mobile toggles plus a debug log of every tool call and `widgetState`.

### Without a UI

```bash
npm start                                   # terminal 1
npx tsx scripts/e2e.ts                      # terminal 2: drives every tool as two users, prints batches
npx tsx scripts/probe-repliers.ts           # live provider check (4 Repliers calls)
npx @modelcontextprotocol/inspector         # optional: point it at http://localhost:3000/mcp
npm test                                    # unit + tool tests, no network
```

## Widget

One Preact app in `web/src`, built by `web/build.ts` (esbuild) into a single self-contained
`web/dist/home-finder.html` with the JS and CSS inlined, about 63 KB. `npm start`, `npm run dev` and
`npm run dev:widget` build it first. The widget makes no network calls of its own: data comes through
tools, and photos load from `cdn.repliers.io` (the only CSP domain).

| Screen | Shown for | What it does |
|---|---|---|
| Search form | `show_search_form` | Price slider, 5-region map (all on), beds/baths steppers, home type, free text. Submits `start_search` and flips to batch 1 in place. |
| Batch card | `start_search`, `next_batch` | "What I've learned" pills (× removes one), 2 close + 1 labeled stretch, ✓ / ✕ with a feedback panel (chips + optional note, Skip), a skippable nudge if nothing was rated, then "Show me a new batch" as a follow-up message. |
| Fullscreen | `show_list`, `show_saved`, or the card's buttons | Learned rail with every rule and the basics (Edit), All matches (sort, Load more, Seen/Saved badges) and Saved homes (chips, note, round, Remove). |
| Details | any tile | All photos, room-quality bars, facts and the full description, with ✓ / ✕. |

```
web/src/host.ts          the only file that touches window.openai (swap it for another host)
web/src/contract.ts      types for docs/tool-contract.md
web/src/App.tsx          screen routing, shared state, widgetState persistence
web/src/ratings.tsx      check/cross state and record_feedback calls, shared by every screen
web/src/followup.ts      the "Round N: Liked …" message for the model (unit tested)
web/src/components/*     SearchForm, RegionMap, BatchCard, HomeTile, FeedbackPanel, LearnedStrip,
                         PhotoCarousel, Browse, Details
scripts/dev-widget.ts    local harness server; web/dev/* is its page and window.openai mock
```

Behaviour worth knowing:
- A tap on ✓ / ✕ saves the verdict right away; Done sends the chips and note as a second call.
  Tapping the same verdict again clears it.
- A card belongs to one tool call. Its ratings, the batch it flipped to and the latest learned strip are
  kept in `widgetState`, so reloading the chat restores the card. Once a round is sent, that card shows
  "Feedback sent" and its buttons lock; the same homes can still be re-rated in the list or saved view.
- Theme follows ChatGPT (`window.openai.theme`); the card reports its height with `notifyIntrinsicHeight`.

## Architecture

```
ChatGPT ──MCP (streamable HTTP, /mcp)──► tools (src/tools)
                                            │  structuredContent → widget (ui://widget/home-finder.html)
                                            ▼
                              sessions (src/session)  per user (openai/subject) → per search
                                            │  criteria, rules, ratings, shown homes, cached pool
                                            ▼
                               engine (src/engine)  pure functions: rules, similarity, batch picking
                                            │
                                            ▼
                     ListingProvider (src/provider)  the only code that knows Repliers
                        RepliersProvider ─► shared queue (1 req/s, retry + backoff)
                                         ─► response cache (hash of request, TTL, in-flight coalescing)
                                         ─► normalize (strip "SAMPLE DATA", photos, room quality, region)
```

The design is the production one, with the free tier's limits handled in the provider layer.
Moving to a paid plan or a live MLS feed changes settings (pool size, cache TTL, rate) or swaps the
provider, not the tools or the engine.

### When Repliers is called

| Event | Repliers calls |
|---|---|
| `start_search` | 1: hard criteria widened by the stretch margin, newest first, 100 homes (one page) |
| `next_batch`, normally | 0: picks from the cached pool on the server |
| Fewer than 10 unseen homes pass every rule | 1 refill, with the rules pushed down as filters (each distinct refill runs once) |
| First "Bright and airy" or "Too dark" chip | 1, once per search: photo ranking for natural light (top 50) |
| List view pages past the pool | 1 per extra page of 100 |
| Hard criteria change, or the pool is older than `CACHE_TTL_SECONDS` | 1: new base query |

A typical session is 1 call to start and 0 to 2 more. Two users with identical requests share one
call through the cache. Photos load straight from `cdn.repliers.io` in the widget and use no quota.

Free-tier facts the provider works around (tested Dec 2026): `resultsPerPage` caps at 100; image search
returns only its top 50 and can't be paged; `minBaths` must be a whole number (rounded down, then
filtered exactly); room-quality filters take rating words, so exact thresholds are applied after the fetch;
condos, townhomes and many houses are filed under `class=condo`, so both classes are queried.

### What a home is scored on

These features are the full list. Hard criteria, rules and similarity all use them, and nothing else is scored.

| Feature | Source | Used by |
|---|---|---|
| Price | `listPrice` | hard criteria, Too pricey, similarity |
| Price per sq ft | price ÷ sqft | Good value, similarity |
| Square feet | `details.sqft` | Good size, Too small, similarity |
| Year built | `details.yearBuilt` | Too old, Modern and updated, Old-home charm, similarity |
| Beds, baths | `details.numBedrooms`, `numBathrooms` | hard criteria, similarity |
| Lot size | `lot.acres` | Love the yard, Small or no yard |
| Room quality (kitchen, bathroom, living, exterior, overall) | `imageInsights` scores, 0 to 6 | kitchen and bathroom chips, Modern and updated, Too plain, similarity |
| Natural light | photo-ranking order, fetched once | Bright and airy, Too dark |
| Neighborhood | `address.neighborhood` | Great location (boost), Wrong area (exclude) |
| Region | which of the 5 region polygons the home is in | hard criteria, stretch |
| Home type | `details.style` | hard criteria (never bent) |

Rules from chips use the rated home's own value as the threshold (for example "Too old" on a 1978 home
makes "Built after 1978"). The newest rule on the same attribute and direction replaces the older one.
A home that breaks any rule, or misses one hard criterion by no more than the stretch margin
(price 10%, 1 bed, 1 bath, a neighboring region), can only appear as the stretch home.
Similarity to liked and passed homes orders the homes within each group. A wish the server can't
measure ("near coffee shops") is kept as a "Noted" pill and passed to the model, not scored.

### Project layout

```
src/server.ts              HTTP entry, /mcp and /health
src/tools/register.ts      8 tools + widget resource registration
src/tools/present.ts       structuredContent builders (see docs/tool-contract.md)
src/session/store.ts       in-memory users and searches (swap for Redis/Postgres in production)
src/session/pool.ts        per-search pool: when to call Repliers
src/engine/*               rules, hard criteria, similarity, batch picking, pushdown, summary
src/provider/*             ListingProvider, RepliersProvider, queue, cache, normalize
src/regions.ts             5 hand-drawn Austin region polygons and adjacency
src/widget/resource.ts     serves web/dist/home-finder.html, or a stub until the widget is built
web/                       the widget (see Widget above)
```

## Configuration

See `.env.example`. `REPLIERS_API_KEY` is required. Never commit `.env`.

## Known limits (POC)

- State is in memory and resets when the server restarts. Users are kept apart by ChatGPT's anonymized
  `openai/subject`, and there is no sign-in.
- Austin city only (no suburbs). About 7% of "Austin" sample listings (Lakeway, Bee Cave) fall outside the
  5 regions and are excluded.
- Natural light covers only the top 50 photo-ranked homes. Others count as unknown, which never fails a rule.
- Room size can't be judged from the data, so "the bathroom looks small" stays a note.
