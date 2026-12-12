/**
 * Checks the path ChatGPT uses: public URL -> tunnel -> this server -> tools and widget.
 *
 *   npm run check -- https://abc123.ngrok-free.app
 *   npm run check                      (defaults to http://localhost:3000)
 *
 * Each step prints OK or what went wrong. When it works, `npm start` prints matching [mcp] lines.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/+$/, "").replace(/\/mcp$/, "");
const ok = (s: string) => console.log(`  OK   ${s}`);
const bad = (s: string) => {
  console.log(`  FAIL ${s}`);
  process.exitCode = 1;
};

console.log(`Checking ${base}`);

// 1. Plain HTTP: is anything answering, and is it this server (not a tunnel warning page)?
try {
  const r = await fetch(`${base}/health`, { headers: { "ngrok-skip-browser-warning": "1" } });
  const text = await r.text();
  if (r.ok && text.includes('"ok":true')) {
    const h = JSON.parse(text);
    ok(`/health answered (widget: ${h.widget}, Repliers key set: ${h.repliers_key_set})`);
    if (h.widget !== "built") bad("widget is the stub. Run npm start (it builds web/dist/home-finder.html first).");
  } else {
    bad(`/health returned HTTP ${r.status}: ${text.slice(0, 200).replace(/\s+/g, " ")}`);
    console.log("       If that is an ngrok error page, ngrok isn't forwarding to this server (check `ngrok http 3000`).");
  }
} catch (e) {
  bad(`couldn't reach ${base}: ${(e as Error).message}`);
  console.log("       Is ngrok running, and is this its current URL? Free ngrok URLs change on every restart.");
  process.exit(1);
}

// 2. MCP, the way ChatGPT calls it.
try {
  const client = new Client({ name: "check-tunnel", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  const tools = await client.listTools();
  ok(`tools/list: ${tools.tools.length} tools (${tools.tools.map((t) => t.name).join(", ")})`);

  const res = await client.listResources();
  const widget = res.resources.find((r) => r.uri.startsWith("ui://widget/home-finder"));
  if (widget) ok(`resources/list: ${widget.uri} (${widget.mimeType})`);
  else bad("resources/list has no ui://widget/home-finder-*.html");

  const read = await client.readResource({ uri: widget?.uri ?? "ui://widget/home-finder.html" });
  const html = (read.contents[0] as { text?: string })?.text ?? "";
  if (html.includes('id="root"')) ok(`resources/read: widget HTML, ${Math.round(html.length / 1024)} KB`);
  else bad(`resources/read returned ${html.length} chars that don't look like the built widget`);

  const form = await client.callTool({ name: "show_search_form", arguments: {} });
  const view = (form.structuredContent as { view?: string })?.view;
  if (!form.isError && view === "form") ok("tools/call show_search_form: form view");
  else bad(`tools/call show_search_form: ${JSON.stringify(form).slice(0, 200)}`);
  await client.close();
} catch (e) {
  bad(`MCP call to ${base}/mcp failed: ${(e as Error).message}`);
}

console.log(process.exitCode ? "\nSomething above failed." : "\nAll good. Use this URL + /mcp as the plugin's Server URL in ChatGPT.");
