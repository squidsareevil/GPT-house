/**
 * End-to-end smoke test against a running server (npm start), the way ChatGPT drives it.
 * Usage: npx tsx scripts/e2e.ts [http://localhost:3000/mcp]
 * Makes a handful of real Repliers calls (most later reads hit the cache).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.argv[2] ?? "http://localhost:3000/mcp";
const client = new Client({ name: "e2e", version: "0.0.1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

async function call(subject: string, name: string, args: Record<string, unknown> = {}): Promise<Any> {
  const r: Any = await client.callTool({ name, arguments: args, _meta: { "openai/subject": subject } });
  if (r.isError) throw new Error(`${name}: ${r.content?.[0]?.text}`);
  return r;
}
const brief = (h: Any) =>
  `${h.slot ?? "-"} ${h.address} $${h.price} ${h.beds}bd ${h.sqft}sqft ${h.year_built} | ${h.stretch_reason ?? ""} | ${h.why}`;

const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => `${t.name}${(t._meta as Any)?.ui?.resourceUri ? "*" : ""}`).join(", "));
const res = await client.listResources();
console.log("resources:", res.resources.map((r) => `${r.uri} (${r.mimeType})`).join(", "));

const A = "user-a";
const B = "user-b";
const form = await call(A, "show_search_form", { prefill: { beds_min: 3, price_max: 650000 } });
console.log("form criteria:", JSON.stringify(form.structuredContent.criteria));

let b = await call(A, "start_search", { criteria: form.structuredContent.criteria });
let s = b.structuredContent;
console.log(`\nA round ${s.round} search ${s.search_id} pool_remaining ${s.pool_remaining}`);
s.homes.forEach((h: Any) => console.log("  " + brief(h)));

// Rate round 1: like #1 with chips, pass #2 with chips, skip #3
const [h1, h2] = s.homes;
await call(A, "record_feedback", { listing_id: h1.listing_id, round: 1, verdict: "like", chips: ["Great kitchen", "Good size"] });
const fb = await call(A, "record_feedback", {
  listing_id: h2.listing_id,
  round: 1,
  verdict: "pass",
  chips: ["Too old", "Too dark"],
  note: "busy street",
});
console.log("pills after feedback:", fb.structuredContent.pills.map((p: Any) => p.label).join(" | "));

b = await call(A, "next_batch", { rule_updates: { add: [{ attribute: "note", op: "boost", value: "quiet street" }] } });
s = b.structuredContent;
console.log(`\nA round ${s.round} pool_remaining ${s.pool_remaining} low=${s.running_low}`);
s.homes.forEach((h: Any) => console.log("  " + brief(h)));
console.log("summary:", s.learned_summary);
console.log("content:", b.content[0].text);

// B is isolated from A
const bb = await call(B, "start_search", { criteria: { regions: ["east"] } });
console.log(
  `\nB round ${bb.structuredContent.round}, rules ${bb.structuredContent.learned.length}, regions`,
  bb.structuredContent.homes.map((h: Any) => h.region).join(","),
);

// Remove a pill, change criteria
const rid = s.learned.find((r: Any) => r.attribute === "year_built")?.id;
const up = await call(A, "update_preferences", { remove: rid ? [rid] : [], criteria: { price_max: 750000 } });
console.log("\nupdate:", up.content[0].text);
b = await call(A, "next_batch");
console.log(`A round ${b.structuredContent.round}:`);
b.structuredContent.homes.forEach((h: Any) => console.log("  " + brief(h)));

const list = await call(A, "show_list", { sort: "best", page: 1 });
console.log(
  `\nlist: ${list.content[0].text} first: ${list.structuredContent.homes
    .slice(0, 3)
    .map((h: Any) => `${h.address}[${h.badge ?? ""}]`)
    .join(", ")}`,
);
const saved = await call(A, "show_saved");
console.log("saved:", saved.content[0].text);
const det = await call(A, "get_home_details", { listing_id: h1.listing_id });
console.log("details:", det.content[0].text.slice(0, 300));

const health = await fetch(url.replace(/\/mcp$/, "/health")).then((r) => r.json());
console.log("\nhealth:", JSON.stringify(health));
await client.close();
