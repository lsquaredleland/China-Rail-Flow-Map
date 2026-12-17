/* Bundle the React + TSX sources into the inline module script that
   dist/index.html carries (plus hashed lazy chunks in dist/assets), and inline src/styles/*.css into its <style>. Run with: bun bundle.mjs
   Produces dist/index.html from index.template.html (head + CSS verbatim)
   and copies public/assets into dist/assets. */
import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { relative, resolve, sep } from "node:path";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { minify as terser } from "terser";
import { deckTrim } from "./tools/deck-trim.mjs";

const TERSER_VERSION = JSON.parse(readFileSync("node_modules/terser/package.json", "utf8")).version;

// Content-hash the Brotli data packs: public/assets/<name>.json.br (and
// <name>.safetensors.br, <name>.bin.br) is served as dist/assets/<name>.<hash8>.json.br so the files can be
// `immutable`, and the name -> hashed-path map is baked into the bundle
// (index.html is the revalidated entry point that carries it). Source
// names stay unchanged for the pipeline scripts.
// The JSON tables, timetable, flow maps, shared file and national files stay in public/assets
// for the tests and pipeline tools (and the octi asset's sha pin); the client
// loads their .safetensors / .bin twins, so they are not deployed.
const TOOLS_ONLY = new Set([
  "atlas-v2-out-tables.json.br",
  "atlas-v2-in-tables.json.br",
  "atlas-v2-schedules.json.br",
  "atlas-v2-out-map.json.br",
  "atlas-v2-in-map.json.br",
  "atlas-v2-shared.json.br",
  "atlas-v2-national-index.json.br",
  "atlas-v2-national-entries.json.br",
  "atlas-v2-national-trains.json.br",
]);
const assetManifest = {};
const hashedAssets = [];
for (const f of readdirSync("public/assets")) {
  const ext = /\.(json|safetensors|bin)\.br$/.exec(f);
  if (!ext || TOOLS_ONLY.has(f)) continue;
  const bytes = readFileSync(`public/assets/${f}`);
  const h = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  const hashed = f.replace(ext[0], `.${h}.${ext[1]}.br`);
  assetManifest[`assets/${f.slice(0, -3)}`] = `assets/${hashed}`;
  hashedAssets.push([f, hashed, bytes]);
}
// The starter files (src/starter.ts, docs/PACK_FORMAT.md "Starter files"):
// each names its origin in its own safetensors header (`__metadata__`).
// Their list is baked into the bundle (the loader picks one) and into the
// pre-paint script (which preloads it), so adding a city needs no client
// change.
const { brotliDecompressSync } = await import("node:zlib");
const starters = readdirSync("public/assets")
  .filter((f) => /^atlas-v2-starter-.*\.safetensors\.br$/.test(f))
  .sort()
  .map((f) => {
    const u8 = brotliDecompressSync(readFileSync(`public/assets/${f}`));
    let md = null;
    try {
      const hl = Number(u8.readBigUInt64LE(0));
      md = JSON.parse(u8.subarray(8, 8 + hl).toString("utf8")).__metadata__;
    } catch {
      /* reported below */
    }
    if (md?.format !== "crfm-starter-1" || typeof md.zh !== "string" || typeof md.en !== "string") {
      console.error(`${f}: no starter header; rerun \`just starters\``);
      process.exit(1);
    }
    return { zh: md.zh, en: md.en, url: `assets/${f.slice(0, -3)}` };
  });
const manifestDefine = {
  __ASSET_MANIFEST__: JSON.stringify(JSON.stringify(assetManifest)),
  __STARTERS__: JSON.stringify(JSON.stringify(starters)),
};
// Whether a visit with a starter also preloads the full phase-1 files beside
// it (true) or fetches them once the starter has landed (false). Chosen by
// measurement: docs/DECISIONS.md, 2026-12-16 "starter preload".
const FULL_WITH_STARTER = false;

// Two esbuild passes so the inlined entry never statically imports a shared
// chunk (esbuild would hoist runtime helpers used by both into one, and every
// visitor would then fetch it):
//   1. the lazy graph: src/components/map/deck/DeckHost.ts -> hashed
//      dist/assets/DeckHost-<hash>.js (+ its own shared chunks);
//   2. the app entry src/main.tsx, inlined into index.html as a module script,
//      with load.ts's import("./DeckHost") pointed at the hashed file.
// Lazy code must therefore not rely on module-level state shared with the
// entry (pass state in, e.g. via MapCtx). Nothing is written until the checks pass.
const esbuild = await import("esbuild");
const common = {
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  outdir: "dist",
  metafile: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"', ...manifestDefine },
};
const relOf = (f) => relative(resolve("dist"), f.path).split(sep).join("/");
// After esbuild, terser folds what esbuild leaves (about 4% of the brotli
// size). Its version and options go into a banner, which esbuild counts in the
// chunk names and terser then drops: new output never reuses an old name.
// "some" keeps the licence notices (React's and the rest).
const TERSER = { module: true, ecma: 2020, compress: { passes: 3 }, mangle: true, format: { comments: "some" } };
const terserStamp = `/* terser ${TERSER_VERSION} ${JSON.stringify(TERSER)} */`;
const squeeze = async (text) => (await terser(text, structuredClone(TERSER))).code;
const lazy = await esbuild.build({
  ...common,
  plugins: [deckTrim()],
  banner: { js: terserStamp },
  entryPoints: { DeckHost: "src/components/map/deck/DeckHost.ts" },
  splitting: true,
  entryNames: "assets/[name]-[hash]",
  chunkNames: "assets/[name]-[hash]",
  // Shipped as Brotli bytes, like the data files (written below).
  outExtension: { ".js": ".js.br" },
});
// The lazy graph is imperative (C23): a React in it would be a second copy,
// whose hooks throw against the entry's. Fail the build if one gets bundled.
const reactInputs = Object.keys(Object.assign({}, ...Object.values(lazy.metafile.outputs).map((o) => o.inputs))).filter(
  (i) => /node_modules\/(react|react-dom|scheduler)\//.test(i),
);
if (reactInputs.length) {
  console.error(`React inputs in the lazy deck graph (${reactInputs.length}), e.g. ${reactInputs[0]}`);
  process.exit(1);
}
const chunkOuts = await Promise.all(
  lazy.outputFiles.map(async (f) => ({ rel: relOf(f), contents: await squeeze(f.text) })),
);
const deckChunks = chunkOuts.filter((o) => /^assets\/DeckHost-[^/]+\.js\.br$/.test(o.rel));
if (deckChunks.length !== 1 || chunkOuts.some((o) => !/^assets\/[^/]+\.js\.br$/.test(o.rel))) {
  console.error("unexpected lazy outputs:", chunkOuts.map((o) => o.rel).join(", "));
  process.exit(1);
}
const deckUrl = "./" + deckChunks[0].rel;
const pointAtChunk = {
  name: "deck-chunk",
  setup(b) {
    b.onResolve({ filter: /^\.\/DeckHost$/ }, (a) =>
      a.kind === "dynamic-import" ? { path: deckUrl, external: true } : undefined,
    );
  },
};
const app = await esbuild.build({
  ...common,
  entryPoints: { main: "src/main.tsx" },
  plugins: [pointAtChunk],
});
const entryOut = app.outputFiles.find((o) => relOf(o) === "main.js");
if (app.outputFiles.length !== 1 || !entryOut) {
  console.error("unexpected entry outputs:", app.outputFiles.map(relOf).join(", "));
  process.exit(1);
}
const entryText = await squeeze(entryOut.text);
if (!entryText.includes(deckUrl)) {
  console.error(`entry does not reference ${deckUrl}; the lazy import was not rewired`);
  process.exit(1);
}
// The inlined entry must stay deck-free, or every visitor pays for deck.gl.
const heavy = /node_modules\/(@deck\.gl|@luma\.gl)\//;
const entryMeta = Object.values(app.metafile.outputs)[0];
const leaked = Object.keys(entryMeta.inputs).filter((i) => heavy.test(i));
if (leaked.length) {
  console.error(`@deck.gl/@luma.gl inputs leaked into the inlined entry (${leaked.length}), e.g. ${leaked[0]}`);
  process.exit(1);
}
// Opt-in: META=1 writes the esbuild metafiles to dist/meta-*.json (after dist/ is recreated below).
const metaOut = process.env.META ? { lazy: lazy.metafile, entry: app.metafile } : null;
const DECK_BROTLI_BUDGET = 190 * 1024;
const kb = (n) => (n / 1024).toFixed(1) + " KB";
const pack = (b) =>
  brotliCompressSync(b, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: b.length },
  });
let totalBr = 0;
for (const o of chunkOuts) {
  const b = Buffer.from(o.contents);
  o.packed = pack(b);
  const br = o.packed.length;
  console.log(`chunk ${o.rel}: min ${kb(b.length)}, gzip ${kb(gzipSync(b).length)}, brotli ${kb(br)}`);
  totalBr += br;
}
// DeckHost-*.js plus its shared chunks are all fetched at startup of the map, so
// the budget applies to the whole lazy graph (only deck code lives in it).
console.log(`lazy chunks total brotli: ${kb(totalBr)} (budget ${DECK_BROTLI_BUDGET / 1024} KB)`);
if (totalBr > DECK_BROTLI_BUDGET) {
  console.error("lazy deck chunks exceed the brotli budget");
  process.exit(1);
}
// The page frame: the app's own opening screen, rendered here to static HTML, so
// the browser can paint it while the script after it is still downloading.
// React replaces it when the app starts (src/main.tsx).
const frameMod = await esbuild.build({
  ...common,
  stdin: {
    contents:
      'import { renderToStaticMarkup } from "react-dom/server.edge"; import { createElement } from "react"; import App from "./src/App"; export const frame = renderToStaticMarkup(createElement(App));',
    resolveDir: ".",
  },
  plugins: [pointAtChunk],
});
const { frame } = await import(
  "data:text/javascript;base64," + Buffer.from(frameMod.outputFiles[0].text).toString("base64")
);
// A literal "</script" inside a JS string (React DOM has one) would end
// the inline script element early; "<\/script" is the same string in JS.
const js = entryText.replace(/<\/script/g, "<\\/script");
if (js.includes("</script")) {
  console.error('bundle still contains a </script" sequence; refusing to inline');
  process.exit(1);
}

const tpl = readFileSync("index.template.html", "utf8");
for (const ph of ["/*__BUNDLE__*/", "/*__CSS__*/", "<!--__FRAME__-->"]) {
  if (!tpl.includes(ph)) {
    console.error(`template is missing the ${ph} placeholder`);
    process.exit(1);
  }
}

// The stylesheet is src/styles/*.css, inlined into the template's <style>
// in this order (later files win ties, so the mobile overrides come last),
// minified like the JS so the source comments stay out of the served page.
const CSS_ORDER = [
  // Generated by scripts/fonts/build_fonts.py: the self-hosted @font-face rules.
  "fonts.css",
  "tokens.css",
  "base.css",
  "controls.css",
  "header.css",
  "toolbar.css",
  "map.css",
  "legend.css",
  "tooltip.css",
  "destination.css",
  "departures.css",
  "histograms.css",
  "schedule.css",
  "timeline.css",
  "cards.css",
  "footer.css",
];
// The skin manifest (src/lib/skin/manifest.ts) and the pre-paint table
// writer (prepaint.ts), bundled for Node and imported here.
const skinMod = await esbuild.build({
  stdin: {
    contents: 'export { SKIN_MANIFEST } from "./manifest"; export { fillSkinTables } from "./prepaint";',
    resolveDir: "src/lib/skin",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { SKIN_MANIFEST, fillSkinTables } = await import(
  "data:text/javascript;base64," + Buffer.from(skinMod.outputFiles[0].text).toString("base64")
);
// The phase-1 data files (src/phase1.ts) and the starter tables writer
// (src/starter.ts), for the preload hints.
const phase1Mod = await esbuild.build({
  stdin: {
    contents:
      'export { ALWAYS_PRELOAD_URLS, FULL_PHASE1_URLS } from "./phase1"; export { fillStarterTables } from "./starter";',
    resolveDir: "src",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { ALWAYS_PRELOAD_URLS, FULL_PHASE1_URLS, fillStarterTables } = await import(
  "data:text/javascript;base64," + Buffer.from(phase1Mod.outputFiles[0].text).toString("base64")
);
const cssOnDisk = readdirSync("src/styles").filter((f) => f.endsWith(".css"));
const unlisted = cssOnDisk.filter((f) => !CSS_ORDER.includes(f));
if (unlisted.length) {
  console.error("src/styles has files missing from CSS_ORDER in bundle.mjs:", unlisted.join(", "));
  process.exit(1);
}
// A skin's own stylesheet: src/styles/skins/<id>/*.css in the manifest's
// `css` order, built into one hashed dist/assets/<id>.<hash8>.css that the
// pre-paint script loads only for that skin. Every folder must belong to a
// skin with `css`, and every .css file in it must be listed.
for (const d of readdirSync("src/styles/skins", { withFileTypes: true })) {
  if (d.isDirectory() && !SKIN_MANIFEST[d.name]?.css) {
    console.error(`src/styles/skins/${d.name} is not the css folder of a skin in src/lib/skin/manifest.ts`);
    process.exit(1);
  }
}
const minCss = async (files) =>
  (
    await esbuild.transform(files.map((f) => readFileSync(f, "utf8")).join("\n"), { loader: "css", minify: true })
  ).code.trimEnd();
const css = await minCss(CSS_ORDER.map((f) => `src/styles/${f}`));
const skinCss = {};
for (const [id, { css: files }] of Object.entries(SKIN_MANIFEST)) {
  if (!files) continue;
  const dir = `src/styles/skins/${id}`;
  const onDisk = readdirSync(dir).filter((f) => f.endsWith(".css"));
  const missing = onDisk.filter((f) => !files.includes(f));
  const absent = files.filter((f) => !onDisk.includes(f));
  if (missing.length || absent.length) {
    if (missing.length)
      console.error(`${dir} has files missing from its css list in the manifest:`, missing.join(", "));
    if (absent.length) console.error(`the manifest lists files ${dir} does not have:`, absent.join(", "));
    process.exit(1);
  }
  const text = await minCss(files.map((f) => `${dir}/${f}`));
  skinCss[id] = { name: `assets/${id}.${createHash("sha256").update(text).digest("hex").slice(0, 8)}.css`, text };
}

// Start from an empty dist/ so stale hashed files never accumulate.
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
// Dot entries (local tool state such as .omc) are never published.
for (const f of readdirSync("public")) {
  if (f.startsWith(".")) continue;
  cpSync(`public/${f}`, `dist/${f}`, { recursive: true, filter: (src) => !/\/\.[^/]+$/.test(src) });
}
// Swap the unhashed packs the copy above brought along for hashed ones.
for (const [f, hashed, bytes] of hashedAssets) {
  rmSync(`dist/assets/${f}`);
  writeFileSync(`dist/assets/${hashed}`, bytes);
}
for (const f of TOOLS_ONLY) rmSync(`dist/assets/${f}`, { force: true });
// Hashed lazy chunks (deck.gl etc.), compressed here: the host does it on the
// fly at a lower setting. vercel.json names the encoding and the type.
mkdirSync("dist/assets", { recursive: true });
for (const o of chunkOuts) writeFileSync(`dist/${o.rel}`, o.packed);
for (const { name, text } of Object.values(skinCss)) writeFileSync(`dist/${name}`, text);
// Content Security Policy as a <meta> tag: the two inline scripts (theme
// bootstrap, the entry bundle) are allowed by their SHA-256 hashes, taken
// after every substitution above, so no other
// inline script can run. deck.gl's loaders start workers from blob: URLs. The
// Google hosts are the ones GA4 documents. frame-ancestors only works as a
// header, so it is in vercel.json.
// The pre-paint skin tables first, while the template is still only itself.
// Preload hints for the phase-1 data files, so they download beside the
// bundle instead of after it. A link is not a script, so the CSP hashes are
// untouched. as=fetch + crossorigin=anonymous matches the app's plain
// same-origin fetch(url) (credentials same-origin), so the browser reuses
// the preloaded response.
const hashedHref = (u) => {
  if (!assetManifest[u]) {
    console.error(`data file ${u} is not in the asset manifest`);
    process.exit(1);
  }
  return assetManifest[u];
};
// The renderer: the deck chunk and every chunk it imports statically, so the
// browser fetches them beside the page instead of one import level at a time.
const deckOut = Object.keys(lazy.metafile.outputs).find((k) => relOf({ path: k }) === deckChunks[0].rel);
const rendererChunks = [deckChunks[0].rel];
for (let i = 0; i < rendererChunks.length; i++) {
  const out = Object.entries(lazy.metafile.outputs).find(([k]) => relOf({ path: k }) === rendererChunks[i]);
  for (const imp of out?.[1].imports ?? []) {
    const rel = relOf({ path: imp.path });
    if (imp.kind === "import-statement" && !rendererChunks.includes(rel)) rendererChunks.push(rel);
  }
}
if (!deckOut) {
  console.error("the deck chunk is missing from the lazy metafile");
  process.exit(1);
}
const preloads = [
  ...ALWAYS_PRELOAD_URLS.map(
    (u) => `<link rel="preload" as="fetch" crossorigin="anonymous" href="${hashedHref(u)}" />`,
  ),
  ...rendererChunks.map((r) => `<link rel="modulepreload" href="./${r}" />`),
].join("\n    ");
// The data preloads that depend on the visit (the starter for its city, else
// the full phase-1 files) are written by the pre-paint script from these tables.
let html = fillSkinTables(tpl, (id) => skinCss[id].name);
html = fillStarterTables(html, starters, hashedHref, FULL_PHASE1_URLS, FULL_WITH_STARTER)
  .replace("<!--__PRELOADS__-->", () => preloads)
  .replace("/*__CSS__*/", () => css)
  .replace("<!--__FRAME__-->", () => frame)
  .replace("/*__BUNDLE__*/", () => js);
const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (inlineScripts.length !== 2) {
  console.error(`expected 2 inline scripts for the CSP hashes, found ${inlineScripts.length}`);
  process.exit(1);
}
const hashes = inlineScripts.map((s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`);
const csp = [
  "default-src 'self'",
  `script-src 'self' ${hashes.join(" ")} https://www.googletagmanager.com`,
  "style-src 'self' 'unsafe-inline'",
  // Every face is self-hosted (public/fonts: scripts/fonts/build_fonts.py, and the CRT look's Hershey Simplex)
  "font-src 'self'",
  "img-src 'self' data: blob: https://*.google-analytics.com https://*.googletagmanager.com",
  "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");
const charset = '<meta charset="utf-8" />';
if (!html.includes(charset)) {
  console.error("template is missing the charset meta the CSP is placed after");
  process.exit(1);
}
html = html.replace(charset, () => `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
writeFileSync("dist/index.html", html);
// The same page as Brotli bytes at an unlisted address, to check on the live host
// that every client can read it before index.html ships this way (docs/HOSTING.md).
const packedPage = pack(Buffer.from(html));
writeFileSync("dist/page-check.html", packedPage);
console.log(`page: brotli ${kb(packedPage.length)}`);
if (metaOut) for (const [k, m] of Object.entries(metaOut)) writeFileSync(`dist/meta-${k}.json`, JSON.stringify(m));
console.log("dist/index.html written, bundle bytes:", js.length);
