/**
 * Widget resource registration.
 *
 * One HTML bundle renders every screen, chosen by `structuredContent.view`.
 * The real UI is built in a separate thread into `web/dist/home-finder.html` (single self-contained file).
 * Until that file exists, a stub that dumps the tool output is served so the server is testable end to end.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const here = dirname(fileURLToPath(import.meta.url));
export const WIDGET_BUILD_PATH = resolve(here, "../../web/dist/home-finder.html");


export function widgetResourceMeta(): Record<string, unknown> {
  const domain = config.publicHost ? `https://${config.publicHost}` : undefined;
  return {
    ui: {
      prefersBorder: true,
      csp: {
        // Photos load straight from the Repliers CDN; the widget makes no direct API calls.
        // Basemap tiles behind the region picker come from Esri's public canvas service.
        resourceDomains: ["https://cdn.repliers.io", "https://server.arcgisonline.com"],
        connectDomains: [],
      },
      ...(domain ? { domain } : {}),
    },
    "openai/widgetDescription":
      "Austin home finder: a search form, then rounds of 3 homes (2 close matches + 1 labeled stretch) the user rates, " +
      "plus a fullscreen list view and saved homes.",
    "openai/widgetPrefersBorder": true,
    "openai/widgetCSP": { connect_domains: [], resource_domains: ["https://cdn.repliers.io", "https://server.arcgisonline.com"] },
    ...(domain ? { "openai/widgetDomain": domain } : {}),
    "openai/ui": { availableDisplayModes: ["inline", "fullscreen"] },
  };
}

export function widgetHtml(): string {
  if (existsSync(WIDGET_BUILD_PATH)) return readFileSync(WIDGET_BUILD_PATH, "utf8");
  return STUB_HTML;
}

/** Placeholder until the real widget lands: shows the view name and raw structuredContent. */
const STUB_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{font:14px/1.4 system-ui,sans-serif;margin:0;padding:12px;color:#111}
  h1{font-size:15px;margin:0 0 8px} pre{white-space:pre-wrap;word-break:break-word;background:#f5f5f5;padding:8px;border-radius:8px;max-height:480px;overflow:auto}
  .homes{display:flex;gap:8px;flex-wrap:wrap} .home{flex:1 1 200px;border:1px solid #ddd;border-radius:10px;padding:8px}
  .home img{width:100%;height:120px;object-fit:cover;border-radius:6px;background:#eee}
</style></head>
<body>
<h1>Austin home finder <small>(widget stub: view = <span id="view">…</span>)</small></h1>
<div class="homes" id="homes"></div>
<pre id="out">Waiting for tool output…</pre>
<script>
  function render(){
    var o = (window.openai && window.openai.toolOutput) || null;
    if(!o) return;
    document.getElementById('view').textContent = o.view || '?';
    var homes = document.getElementById('homes'); homes.innerHTML='';
    (o.homes||[]).forEach(function(h){
      var d=document.createElement('div'); d.className='home';
      var img = h.photos && h.photos[0] ? '<img src="'+h.photos[0].url+'" alt="">' : '';
      d.innerHTML = img + '<b>'+h.address+'</b><br>$'+(h.price||0).toLocaleString()+' · '+(h.beds??'?')+' bd · '+(h.baths??'?')+' ba'
        + (h.slot ? '<br><i>'+(h.slot==='stretch' ? (h.stretch_reason||'Stretch') : 'Close match')+'</i>' : '')
        + (h.why ? '<br>'+h.why : '');
      homes.appendChild(d);
    });
    document.getElementById('out').textContent = JSON.stringify(o, null, 2);
  }
  window.addEventListener('openai:set_globals', render);
  render();
</script>
</body></html>`;

/**
 * The widget's resource URI carries a hash of the built HTML, e.g.
 * ui://widget/home-finder-3f9a1c2e.html. ChatGPT caches widget templates by URI, so a new
 * build must get a new URI or ChatGPT keeps showing the old UI after "Refresh". Computed
 * once at startup (npm start rebuilds the widget first); restart the server after a rebuild.
 */
export const WIDGET_URI_PREFIX = "ui://widget/home-finder";
export const WIDGET_URI = `${WIDGET_URI_PREFIX}-${createHash("sha256").update(widgetHtml()).digest("hex").slice(0, 8)}.html`;
