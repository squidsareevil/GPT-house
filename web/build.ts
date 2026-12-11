/**
 * Builds the widget into one self-contained HTML file: web/dist/home-finder.html.
 * esbuild bundles web/src (Preact + TSX + CSS); the JS and CSS are inlined so ChatGPT
 * loads a single resource and the CSP needs no script or style domains.
 *
 *   npx tsx web/build.ts           one build
 *   npx tsx web/build.ts --watch   rebuild on change (pair with npm run dev:widget)
 */
import * as esbuild from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, "dist/home-finder.html");
const watch = process.argv.includes("--watch");

const options: esbuild.BuildOptions = {
  entryPoints: [resolve(here, "src/main.tsx")],
  bundle: true,
  write: false,
  outdir: resolve(here, "dist"),
  format: "iife",
  target: ["es2020", "safari15"],
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "none",
  logLevel: "info",
  plugins: [
    {
      name: "inline-html",
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length || !result.outputFiles) return;
          const js = result.outputFiles.find((f) => f.path.endsWith(".js"))?.text ?? "";
          const css = result.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
          mkdirSync(dirname(OUT), { recursive: true });
          writeFileSync(OUT, page(js, css));
          console.log(`[widget] wrote ${OUT} (${(Buffer.byteLength(page(js, css)) / 1024).toFixed(1)} KB)`);
        });
      },
    },
  ],
};

/** `</script` inside the bundle would end the tag early; escape it. */
const safe = (s: string) => s.replace(/<\/(script|style)/gi, "<\\/$1");

function page(js: string, css: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Austin home finder</title>
<style>${safe(css)}</style>
</head>
<body>
<div id="root"></div>
<script>${safe(js)}</script>
</body>
</html>
`;
}

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
