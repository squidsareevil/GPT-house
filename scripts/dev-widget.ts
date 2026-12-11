/**
 * Local dev harness for the home-finder widget: a fake ChatGPT around the real MCP tools.
 *
 *   npx tsx scripts/dev-widget.ts [--live] [--port 5173]      (or: npm run dev:widget)
 *
 * What it runs:
 *   - The real MCP server (registerHomeFinder from src/tools/register.ts) connected to an MCP
 *     Client over an in-memory transport, exactly like test/tools.test.ts.
 *   - Listings come from FixtureProvider (160 synthetic Austin homes, offline, deterministic),
 *     or with --live from the Repliers provider (needs REPLIERS_API_KEY in .env).
 *
 * HTTP routes (node:http, no framework):
 *   GET  /             harness page (web/dev/harness.html): fake chat, toolbar, debug log
 *   GET  /widget?slot=N the widget HTML (widgetHtml(): web/dist/home-finder.html or the stub),
 *                      with the mock window.openai (web/dev/openai-bridge.js) injected right after
 *                      <head>, preceded by that slot's initial globals
 *   POST /api/slot     { globals, subject } -> { slot }   register a widget's initial globals
 *   POST /api/call     { name, arguments, subject } -> raw CallToolResult
 *                      (subject is sent as _meta["openai/subject"], like ChatGPT)
 *   POST /api/reset    forget every search (in-memory session store)
 *   GET  /api/info     { provider, widget }   which provider / widget build is in use
 *
 * Why slots: ChatGPT sets window.openai before the widget's script runs. Passing the globals
 * via postMessage after load would be too late, so the harness registers them first and the
 * server inlines them into the page it serves for that slot.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ListingProvider } from "../src/provider/ListingProvider.js";
import { registerHomeFinder } from "../src/tools/register.js";
import { _resetStore } from "../src/session/store.js";
import { WIDGET_BUILD_PATH, widgetHtml } from "../src/widget/resource.js";
import { FixtureProvider } from "./fixture-provider.js";

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const live = argv.includes("--live");
const portIdx = argv.indexOf("--port");
const port = portIdx >= 0 ? Number(argv[portIdx + 1]) : 5173;
if (!Number.isInteger(port) || port <= 0) throw new Error("--port needs a number");

const here = dirname(fileURLToPath(import.meta.url));
const HARNESS_PATH = resolve(here, "../web/dev/harness.html");
const BRIDGE_PATH = resolve(here, "../web/dev/openai-bridge.js");

// ---------------------------------------------------------------------------
// MCP server + client (in memory)
// ---------------------------------------------------------------------------

async function makeProvider(): Promise<ListingProvider> {
  if (!live) return new FixtureProvider();
  // Importing the provider loads .env through src/config.ts (import "dotenv/config").
  const { getProvider } = await import("../src/provider/RepliersProvider.js");
  const { config } = await import("../src/config.js");
  if (!config.repliersApiKey) console.warn("[dev-widget] --live but REPLIERS_API_KEY is not set; tool calls will fail.");
  return getProvider();
}

const provider = await makeProvider();
const mcp = new McpServer({ name: "home-finder-dev", version: "0.0.0" });
registerHomeFinder(mcp, provider);
const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
await mcp.connect(serverSide);
const client = new Client({ name: "dev-widget-harness", version: "0.0.0" });
await client.connect(clientSide);

// ---------------------------------------------------------------------------
// Slots: initial globals per widget iframe
// ---------------------------------------------------------------------------

interface SlotInit {
  subject: string;
  globals: Record<string, unknown>;
}
const slots = new Map<number, SlotInit>();
let nextSlot = 1;

/** JSON that is safe inside a <script> element. */
function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Widget HTML with the init globals and the mock bridge as the first script in <head>. */
function widgetPage(slot: number | null): string {
  const init = (slot != null && slots.get(slot)) || { subject: "dev-user", globals: {} };
  const bridge = readFileSync(BRIDGE_PATH, "utf8"); // read per request so edits apply on reload
  const tag = `<script>window.__OPENAI_MOCK_INIT__=${scriptJson({ slot, ...init })};</script>\n<script>${bridge}</script>\n`;
  const html = widgetHtml();
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + "\n" + tag + html.slice(head.index + head[0].length);
  return tag + html; // no <head>: still runs first
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 20 * 1024 * 1024) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, v: unknown) => send(res, status, JSON.stringify(v), "application/json");

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const route = `${req.method} ${url.pathname}`;

  switch (route) {
    case "GET /":
      return send(res, 200, readFileSync(HARNESS_PATH, "utf8"), "text/html; charset=utf-8");

    case "GET /widget": {
      const s = url.searchParams.get("slot");
      return send(res, 200, widgetPage(s ? Number(s) : null), "text/html; charset=utf-8");
    }

    case "POST /api/slot": {
      const body = await readJson(req);
      const slot = nextSlot++;
      slots.set(slot, {
        subject: typeof body.subject === "string" && body.subject ? body.subject : "dev-user",
        globals: (body.globals as Record<string, unknown>) ?? {},
      });
      return sendJson(res, 200, { slot });
    }

    case "POST /api/call": {
      const body = await readJson(req);
      const name = String(body.name ?? "");
      const subject = typeof body.subject === "string" && body.subject ? body.subject : "dev-user";
      const t0 = Date.now();
      try {
        const result = await client.callTool({
          name,
          arguments: (body.arguments as Record<string, unknown>) ?? {},
          _meta: { "openai/subject": subject },
        });
        console.log(`[call] ${name} (${subject}) ${Date.now() - t0}ms${result.isError ? " isError" : ""}`);
        return sendJson(res, 200, result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.log(`[call] ${name} threw: ${message}`);
        return sendJson(res, 500, { error: message });
      }
    }

    case "POST /api/reset":
      _resetStore();
      slots.clear();
      return sendJson(res, 200, { ok: true });

    case "GET /api/info":
      return sendJson(res, 200, {
        provider: live ? "repliers" : "fixtures",
        widget: existsSync(WIDGET_BUILD_PATH) ? "web/dist/home-finder.html" : "stub (web/dist/home-finder.html not built)",
      });

    default:
      return send(res, 404, "Not found", "text/plain");
  }
}

const http = createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error("[dev-widget]", err);
    if (!res.headersSent) sendJson(res, 500, { error: String(err?.message ?? err) });
  });
});

http.listen(port, () => {
  console.log(`[dev-widget] provider: ${live ? "Repliers (live)" : "fixtures (160 synthetic Austin homes)"}`);
  console.log(`[dev-widget] widget:   ${existsSync(WIDGET_BUILD_PATH) ? WIDGET_BUILD_PATH : "stub (build web/dist/home-finder.html to see the real UI)"}`);
  console.log(`[dev-widget] harness:  http://localhost:${port}/`);
});
