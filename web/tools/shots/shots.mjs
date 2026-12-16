// Deterministic screenshot driver: 14 named scenarios x DPR 1 and 2 = 28 PNGs.
//
// usage: node tools/shots/shots.mjs [base] [outdir] [--dpr 1,2] [--only a,b]
//   base    http(s) URL of a running build, or a directory (default "dist")
//           that is served with the Vercel headers on a free port
//   outdir  default "shots-out"; files are <scenario>@<dpr>x.png
//   env CHROME_PATH overrides the Chrome binary
//   env SHOTS_THEME "light" (default) or "dark": sets both ?theme= and the emulated
//       prefers-color-scheme. (SHOTS_QUERY='&theme=dark' cannot do this: the app
//       reads the first theme parameter, which is always the leading ?theme=.)
//   env SHOTS_QUERY appends to the page URL, e.g. '&skin=terminal'. Each shot waits for
//       window.__deckStats.settled (two identical frames, no pipeline compile pending) before and
//       after the scenario.
//   env SHOTS_FONT_CACHE where the pinned Google Fonts responses live (default
//       ~/.cache/crfm-shots-fonts); delete it to take the fonts Google serves today.
//       Only builds from before the self-hosted fonts (2026-12-16) ask Google.
//
// Determinism: every scenario runs in a fresh browser context (empty
// storage), fixed 1280x800 viewport, light colour scheme, ?theme=light,
// mouse parked off the map, and the 24h animation is paused at an exact
// minute (set through the map API) for the anim-* scenarios. Local macOS GPU
// only: SwiftShader anti-aliasing differs, so do not compare across machines.
//
// Two things the page does not control are pinned here, not in the app:
//  - Web fonts, for older builds. The site now serves its own fonts
//    (public/fonts, scripts/fonts/build_fonts.py), which need no pinning. Builds
//    from before 2026-12-16 load Google Fonts, and fonts.googleapis.com answers
//    the same stylesheet URL with one of two builds (sliced Noto Sans SC and
//    Inter files, or per-weight files) that draw every glyph with slightly
//    different weight, so a whole page of text could change between two shots
//    of one build. The first run stores each Google Fonts response; every later
//    run is served from that store. Kept so an older build can still be shot for
//    comparison with a new one.
//  - CSS transitions are switched off (a stylesheet added here, not an app mode):
//    an element that moved under one (the timeline needle, the legend growing its
//    train rows) kept anti-aliasing that varied run to run. A finished transition
//    ends on the same values, so the captured layout is unchanged.
//  - Partial raster. Chrome runs with --disable-partial-raster, so a changed
//    tile is always rastered whole: a tile last rastered in part (the legend's
//    border next to the timeline) anti-aliased one pixel differently from run to
//    run.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, parseArgs, resolveBase, shotsTheme, sleep } from "../common.mjs";

const { pos, opt } = parseArgs(process.argv.slice(2), ["dpr", "only"]);
const THEME = shotsTheme();
const outDir = path.resolve(pos[1] || "shots-out");
const dprs = (opt.dpr || "1,2").split(",").map(Number);
const only = opt.only ? new Set(opt.only.split(",")) : null;
fs.mkdirSync(outDir, { recursive: true });

const W = 1280,
  H = 800;

/* In-page helpers, serialised into each evaluate. */
const clickBtn = (pg, startsWith) =>
  pg.evaluate((l) => {
    const el = [...document.querySelectorAll("button")].find((e) =>
      (e.getAttribute("aria-label") || e.title || e.textContent).trim().startsWith(l),
    );
    if (el) el.click();
    return !!el;
  }, startsWith);
const click = (pg, sel) =>
  pg.evaluate((s) => {
    const e = document.querySelector(s);
    if (e) e.click();
    return !!e;
  }, sel);
const expandAnim = async (pg) => {
  await click(pg, 'button[title^="Expand 24h"]');
  await sleep(600);
  await pg.evaluate(() => window.__mapApi.setPlaying(false));
};
const setMinute = async (pg, m) => {
  await pg.evaluate((m) => {
    window.__mapApi.setTime(m);
  }, m);
  await sleep(500);
};

/* Serve Google Fonts requests (older builds only) from FONT_CACHE, storing each response on first use. */
const FONT_CACHE = process.env.SHOTS_FONT_CACHE || path.join(os.homedir(), ".cache", "crfm-shots-fonts");
const pinFonts = async (pg) => {
  await pg.setRequestInterception(true);
  pg.on("request", async (req) => {
    const url = req.url();
    if (!/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(url)) return req.continue();
    const key = path.join(FONT_CACHE, crypto.createHash("sha256").update(url).digest("hex"));
    try {
      if (!fs.existsSync(key + ".json")) {
        const res = await fetch(url, { headers: { "user-agent": await pg.browser().userAgent() } });
        if (!res.ok) throw new Error(`${res.status} ${url}`);
        fs.mkdirSync(FONT_CACHE, { recursive: true });
        fs.writeFileSync(key + ".body", Buffer.from(await res.arrayBuffer()));
        fs.writeFileSync(key + ".json", JSON.stringify({ url, type: res.headers.get("content-type") }));
      }
      const { type } = JSON.parse(fs.readFileSync(key + ".json", "utf8"));
      await req.respond({
        status: 200,
        headers: { "access-control-allow-origin": "*" },
        contentType: type,
        body: fs.readFileSync(key + ".body"),
      });
    } catch (e) {
      console.log("  font pin failed, from the network:", e.message);
      await req.continue();
    }
  });
};

/* Wait until the deck renderer has settled (__deckStats.settled). */
const settled = async (pg) => {
  await pg.waitForFunction("window.__deckStats && window.__deckStats.settled", { timeout: 20000 });
};

/* The 14 scenarios, in plan order. Each runs on a freshly loaded page. */
const SCENARIOS = {
  "national-fit": async (pg) => {
    await clickBtn(pg, "National view");
    await sleep(800);
  },
  "guangzhou-initial": async () => {},
  "city-zoom-x10": async (pg) => {
    await pg.evaluate(() => {
      const M = window.__M;
      window.__mapApi.panZoomTo(113.26, 23.13, M.S.current.fitScale * 10);
    });
    await sleep(600);
  },
  "selected-city": async (pg) => {
    await pg.evaluate(() => window.__mapApi.selectDestByZh("深圳"));
    await sleep(1500);
  },
  "selected-city-minimized": async (pg) => {
    await pg.evaluate(() => window.__mapApi.selectDestByZh("深圳"));
    await sleep(1500);
    await click(pg, "#destMin");
    await sleep(800);
  },
  "isolated-train-mid": async (pg) => {
    await pg.evaluate(() => window.__mapApi.selectDestByZh("深圳"));
    await sleep(1500);
    await click(pg, 'button[title^="View full schedule"]');
    await sleep(1200);
    await click(pg, ".tsm-iso-btn");
    await sleep(800);
    await pg.keyboard.press("Escape");
    await sleep(800);
    await expandAnim(pg);
    // Midpoint of the isolated train's journey, from the timeline model.
    await pg.evaluate(() => {
      const M = window.__M;
      const code = M.P.current.isolatedTrainCode;
      const pt = code && M.activeTimeline().getPrepTrain(code);
      window.__mapApi.setTime(pt ? Math.round((pt.depMins + pt.arrMins) / 2) : 600);
    });
    await sleep(600);
  },
  "class-filter-G": async (pg) => {
    await pg.evaluate(() => {
      const el = [...document.querySelectorAll(".cls-filter .cls-btn")].find((e) => e.textContent.trim() === "G");
      if (el) el.click();
    });
    await sleep(1200);
  },
  inbound: async (pg) => {
    await clickBtn(pg, "Inbound");
    await sleep(7000);
  },
  "infra-on": async (pg) => {
    await click(pg, "#tglInfra");
    await sleep(1000);
  },
  night: async (pg) => {
    await clickBtn(pg, "Night mode");
    await sleep(1200);
  },
  "anim-0600": async (pg) => {
    await expandAnim(pg);
    await setMinute(pg, 360);
  },
  "anim-1815": async (pg) => {
    await expandAnim(pg);
    await setMinute(pg, 1095);
  },
  "anim-2350": async (pg) => {
    await expandAnim(pg);
    await setMinute(pg, 1430);
  },
  "labels-on": async (pg) => {
    await click(pg, "#tglLabels");
    await sleep(1000);
  },
};

/* Extended origin-view coverage, opt-in with --extended (not in the 28):
   inbound with a city selected, class filter with a city selected, the
   schedule modal, a minimized panel with the timeline, night + animation. */
const selectSZ = async (pg) => {
  await pg.evaluate(() => window.__mapApi.selectDestByZh("深圳"));
  await sleep(1500);
};
const filterG = (pg) =>
  pg.evaluate(() => {
    const el = [...document.querySelectorAll(".cls-filter .cls-btn")].find((e) => e.textContent.trim() === "G");
    if (el) el.click();
  });
const EXTENDED = {
  "inbound-selected-city": async (pg) => {
    await clickBtn(pg, "Inbound");
    await sleep(7000);
    await selectSZ(pg);
  },
  "class-filter-G-selected": async (pg) => {
    await selectSZ(pg);
    await filterG(pg);
    await sleep(1200);
  },
  "schedule-modal": async (pg) => {
    await selectSZ(pg);
    await click(pg, 'button[title^="View full schedule"]');
    await sleep(1500);
  },
  "anim-1815-night": async (pg) => {
    await clickBtn(pg, "Night mode");
    await sleep(800);
    await expandAnim(pg);
    await setMinute(pg, 1095);
  },
  "anim-1815-selected": async (pg) => {
    await selectSZ(pg);
    await expandAnim(pg);
    await setMinute(pg, 1095);
  },
  "inbound-anim-1815": async (pg) => {
    await clickBtn(pg, "Inbound");
    await sleep(7000);
    await expandAnim(pg);
    await setMinute(pg, 1095);
  },
};
if (opt.extended) Object.assign(SCENARIOS, EXTENDED);

const { url, close } = await resolveBase(pos[0] || "dist");
const browser = await launch({ args: ["--disable-partial-raster"] });
let errors = 0,
  written = 0;
for (const dpr of dprs) {
  for (const [name, run] of Object.entries(SCENARIOS)) {
    if (only && !only.has(name)) continue;
    const ctx = await browser.createBrowserContext();
    const pg = await ctx.newPage();
    pg.on("pageerror", (e) => {
      errors++;
      console.log(`  pageerror [${name}]`, e.message);
    });
    await pg.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: THEME },
      { name: "prefers-reduced-motion", value: "no-preference" },
    ]);
    await pg.setViewport({ width: W, height: H, deviceScaleFactor: dpr });
    await pinFonts(pg);
    await pg.evaluateOnNewDocument(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const s = document.createElement("style");
        s.textContent = "*,*::before,*::after{transition:none!important}";
        document.head.appendChild(s);
      });
    });
    await pg.goto(`${url}/?theme=${THEME}${process.env.SHOTS_QUERY || ""}`, { waitUntil: "networkidle0" });
    await pg.waitForFunction("window.__M && window.__M.P.current.cur && !window.__M.P.current.inLoading", {
      timeout: 60000,
    });
    await sleep(3000); // origin fade-in + staged pack loading settle
    await pg.evaluate(() => document.fonts.ready);
    await settled(pg);
    await run(pg);
    await pg.mouse.move(2, 2);
    await sleep(400);
    await settled(pg);
    await pg.evaluate(() => document.fonts.ready);
    const file = path.join(outDir, `${name}@${dpr}x.png`);
    await pg.screenshot({ path: file });
    written++;
    console.log("wrote", file);
    await ctx.close();
  }
}
await browser.close();
await close();
console.log(`${written} PNGs in ${outDir}${errors ? `, ${errors} pageerror(s)` : ""}`);
process.exit(errors ? 1 : 0);
