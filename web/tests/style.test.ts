// lib/skin: the paper skin reproduces the palette and its literals exactly,
// styles are memoised per (skin, mode, fx), the terminal skin keeps its
// invariants, the session resolves the same in the app and the pre-paint
// script, and the encodings equal the palette helpers they wrap.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  LINE_COLOR,
  NODE_COLOR,
  NODE_SIZE,
  SPEED_BANDS,
  boxSide,
  flowColor,
  legendTitle,
  mapStyle,
  natCityR,
  parseSkin,
  palette,
  rampColor,
  requestedMode,
  resolveMode,
  resolveSession,
  rgba,
  skinHasModeToggle,
  skinOffersGeom,
  speedBand,
  stationR,
} from "../src/lib";
import type { Mode, SkinId } from "../src/lib";
import { SKIN_MANIFEST } from "../src/lib/skin/manifest";
import { fillSkinTables } from "../src/lib/skin/prepaint";
import { HOST_SKINS, SKINS, hostSkin } from "../src/lib/skin/registry";

const MODES: Mode[] = ["light", "dark"];

describe("mapStyle", () => {
  test("memoised: the same (skin, mode, fx) returns the same object; modes and effects differ", () => {
    expect(mapStyle("paper", "light")).toBe(mapStyle("paper", "light"));
    expect(mapStyle("paper", "light")).toBe(mapStyle("paper", "light", null));
    expect(mapStyle("paper", "light")).not.toBe(mapStyle("paper", "dark"));
    expect(mapStyle("paper", "dark").key).toBe("paper|dark|");
    expect(mapStyle("terminal", "dark").fx).toBe("crt");
    expect(mapStyle("terminal", "dark", null).fx).toBeNull();
    expect(mapStyle("terminal", "dark", null)).not.toBe(mapStyle("terminal", "dark"));
    expect(Object.isFrozen(mapStyle("paper", "light").ink)).toBe(true);
  });

  for (const mode of MODES) {
    const dark = mode === "dark";
    const st = mapStyle("paper", mode);
    test(`paper ${mode}: pal is palette(); every palette colour has the same ink`, () => {
      expect(st.pal).toEqual(palette(dark));
      const css = palette(dark) as unknown as Record<string, unknown>;
      const inks = st.ink as unknown as Record<string, { css: string; rgba: number[] }>;
      let n = 0;
      for (const [k, v] of Object.entries(css)) {
        if (typeof v !== "string" || !(k in inks)) continue;
        expect(inks[k].css).toBe(v);
        expect(inks[k].rgba).toEqual(rgba(v));
        n++;
      }
      expect(n).toBe(19);
    });

    test(`paper ${mode}: its literals (the paper pixel gate in code)`, () => {
      const lit = (light: string, night: string) => (dark ? night : light);
      const i = st.ink;
      expect(i.ferryHi.css).toBe(lit("#0284C7", "#7DD3FC"));
      expect(i.ripple.css).toBe(lit("#D97706", "#F59E0B"));
      expect(i.ring.css).toBe(lit("#111111", "#EDEDEA"));
      expect(i.originFill.rgba).toEqual(dark ? [237, 237, 234, 255] : [17, 17, 17, 255]);
      expect(i.originEdge.rgba).toEqual(dark ? [26, 27, 30, 255] : [255, 255, 255, 255]);
      expect(i.labelBox.css).toBe(lit("#ffffff", "#1A1B1E"));
      expect(i.labelBoxText.css).toBe(lit("#111111", "#EDEDEA"));
      expect(i.trainHs.rgba).toEqual([245, 158, 11, 255]);
      expect(i.trainConv.rgba).toEqual([6, 182, 212, 255]);
      expect(i.trainOther.rgba).toEqual([226, 232, 240, 255]);
      expect(i.rushPeak.css).toBe(lit("#C8302A", "#E54035"));
      expect(st.marker.edgeWidth).toBe(dark ? 3 : 1.5);
      expect(st.alpha).toEqual(
        dark
          ? { context: 0.16, isoFlow: 0.06, isoChord: 0.05, isoInfra: 0.08, contextInfra: 0.18, natCityFill: 0.4 }
          : { context: 0.18, isoFlow: 0.08, isoChord: 0.08, isoInfra: 0.1, contextInfra: 0.2, natCityFill: 0.35 },
      );
      expect(st.line).toEqual({ capRounded: true, jointRounded: true });
    });
  }

  test("cardPal: at night the saffron band lifts to #F0B85A; by day it is the palette", () => {
    expect(mapStyle("paper", "light").cardPal).toBe(mapStyle("paper", "light").pal);
    const night = mapStyle("paper", "dark");
    expect(rampColor(480, night.cardPal)).toBe("rgb(240,184,90)");
    expect(rampColor(120, night.cardPal)).toBe(rampColor(120, night.pal));
    expect(rampColor(1080, night.cardPal)).toBe(rampColor(1080, night.pal));
  });
});

describe("terminal skin", () => {
  const t = mapStyle("terminal", "dark");
  test("dark only: light resolves to dark, no day/night toggle, one memoised style", () => {
    expect(SKINS.terminal.modes).toEqual(["dark"]);
    expect(resolveMode("terminal", "light")).toBe("dark");
    expect(skinHasModeToggle("terminal")).toBe(false);
    expect(mapStyle("terminal", "light")).toBe(t);
    expect(t.mode).toBe("dark");
  });

  test("declares speedLimit lines, flat box cities, chained angular flows, a glow, the CRT look", () => {
    expect(t.enc.lineColor).toBe(LINE_COLOR.speedLimit);
    expect(t.enc.nodeColor).toBe(NODE_COLOR.flat);
    expect(t.marker.shape).toBe("box");
    expect(t.line).toEqual({ capRounded: false, jointRounded: false });
    expect(t.flowJoin).toBe("chain");
    expect(t.glow).not.toBeNull();
    expect(t.font.caps).toBe(true);
    expect(SKINS.terminal.fx).toBe("crt");
    expect(skinOffersGeom("terminal")).toBe(true);
  });

  test("invariants: distinct bands, boxes apart from the lines, fonts it loads are in its stacks", () => {
    const bands = t.speedBands.bands;
    expect(bands.length).toBe(SPEED_BANDS.length);
    expect(new Set(bands).size).toBe(bands.length);
    expect(bands).not.toContain(t.speedBands.untagged);
    expect(bands).not.toContain(t.ink.dotEdge.css);
    expect(bands).not.toContain(t.ink.label.css);
    for (const f of t.font.load) {
      const face = /'([^']+)'/.exec(f)![1];
      expect(t.font.family).toContain(`'${face}'`);
    }
  });

  test("ink and pal agree wherever both exist", () => {
    const pal = t.pal as unknown as Record<string, unknown>;
    const inks = t.ink as unknown as Record<string, { css: string }>;
    for (const [k, v] of Object.entries(pal)) if (typeof v === "string" && k in inks) expect(inks[k].css).toBe(v);
  });

  test("paper is untouched by the second skin", () => {
    expect(mapStyle("paper", "light").enc.lineColor).toBe(LINE_COLOR.volume);
    expect(mapStyle("paper", "light").flowJoin).toBe("section");
    expect(mapStyle("paper", "dark").marker.shape).toBe("circle");
    expect(mapStyle("paper", "light").pal).toEqual(palette(false));
    expect(skinOffersGeom("paper")).toBe(false);
    for (const m of ["light", "dark"] as const) {
      const p = mapStyle("paper", m);
      expect(p.fx).toBeNull();
      expect(p.glow).toBeNull();
      expect(p.marker.minRadius).toBe(0);
      expect(p.font.caps).toBe(false);
      expect(p.font.load).toEqual([]);
    }
  });
});

describe("legendTitle", () => {
  const paper = mapStyle("paper", "light");
  const term = mapStyle("terminal", "dark");
  test("paper keeps the view's captions", () => {
    expect(legendTitle(paper, { national: false, direction: "out", cityEn: "Beijing" })).toBe(
      "Fastest time from origin",
    );
    expect(legendTitle(paper, { national: false, direction: "in", cityEn: "Beijing" })).toBe("Fastest time to Beijing");
    expect(legendTitle(paper, { national: false, direction: "in", cityEn: null })).toBe("Fastest time to destination");
    expect(legendTitle(paper, { national: true, direction: "out", cityEn: null })).toBe("All trains of China Rail");
  });
  test("a line colour with its own title names the card in every view", () => {
    for (const national of [false, true])
      for (const direction of ["out", "in"] as const)
        expect(legendTitle(term, { national, direction, cityEn: "Beijing" })).toBe("Section speed limit");
    expect(LINE_COLOR.speedLimit.title).toBe("Section speed limit");
    expect(LINE_COLOR.volume.title).toBeUndefined();
  });
});

describe("skin modes", () => {
  test("paper supports both modes and keeps the requested one", () => {
    expect(SKINS.paper.modes).toEqual(["light", "dark"]);
    expect(resolveMode("paper", "dark")).toBe("dark");
    expect(resolveMode("paper", "light")).toBe("light");
    expect(skinHasModeToggle("paper")).toBe(true);
  });
});

describe("session", () => {
  test("parseSkin: registered ids as is; unknown, empty and null are paper", () => {
    for (const id of Object.keys(SKINS)) expect(parseSkin(id)).toBe(id as SkinId);
    for (const s of ["", null, undefined, "Paper", "neon", "toString", "__proto__"]) expect(parseSkin(s)).toBe("paper");
  });

  test("resolveSession: ?skin= over the stored skin; the skin's effect unless ?fx=off; ?geom=octi", () => {
    expect(resolveSession("", null)).toEqual({ skin: "paper", fx: null, geom: "real" });
    expect(resolveSession("", "terminal")).toEqual({ skin: "terminal", fx: "crt", geom: "real" });
    expect(resolveSession("?skin=paper", "terminal").skin).toBe("paper");
    expect(resolveSession("?skin=bogus", "terminal").skin).toBe("paper");
    expect(resolveSession("?skin=terminal&fx=off", null).fx).toBeNull();
    expect(resolveSession("?skin=terminal&fx=none", null).fx).toBeNull();
    expect(resolveSession("?skin=paper&fx=crt", null).fx).toBeNull();
    expect(resolveSession("?geom=octi", null).geom).toBe("octi");
    expect(resolveSession("?geom=other", null).geom).toBe("real");
  });

  test("the hostname picks the default skin; ?skin= and the stored skin still win", () => {
    expect(hostSkin("minard.lsquared.cc")).toBe("paper");
    expect(hostSkin("terminal.lsquared.cc")).toBe("terminal");
    expect(hostSkin("toString")).toBe("paper");
    expect(resolveSession("", null, "terminal.lsquared.cc")).toEqual({ skin: "terminal", fx: "crt", geom: "real" });
    expect(resolveSession("", null, "minard.lsquared.cc").skin).toBe("paper");
    expect(resolveSession("?skin=paper", null, "terminal.lsquared.cc").skin).toBe("paper");
    expect(resolveSession("", "paper", "terminal.lsquared.cc").skin).toBe("paper");
    expect(resolveSession("?skin=bogus", "paper", "terminal.lsquared.cc").skin).toBe("terminal");
    expect(resolveSession("?fx=off", null, "terminal.lsquared.cc").fx).toBeNull();
    for (const sk of Object.values(HOST_SKINS)) expect(Object.keys(SKINS)).toContain(sk);
  });

  test("requestedMode: ?theme= over the stored theme over the system", () => {
    expect(requestedMode("?theme=night", "light", false)).toBe("dark");
    expect(requestedMode("?theme=day", "dark", true)).toBe("light");
    expect(requestedMode("", "dark", false)).toBe("dark");
    expect(requestedMode("", null, true)).toBe("dark");
    expect(requestedMode("?theme=bogus", "bogus", false)).toBe("light");
  });

  /* The pre-paint script in index.template.html, with its skin tables filled
     in from the manifest as bundle.mjs does, run on a fake window: it must
     pick the same skin, mode and effect as resolveSession + requestedMode +
     resolveMode. */
  const cssHref = (id: SkinId) => `assets/${id}.css`;
  const html = fillSkinTables(readFileSync(new URL("../index.template.html", import.meta.url), "utf8"), cssHref);
  const body = /<script>\s*([\s\S]*?)<\/script>/.exec(html)![1];
  const prePaint = (search: string, store: Record<string, string>, prefersDark: boolean, hostname = "") => {
    const attrs: Record<string, string> = {};
    const win = { location: { search, hostname }, matchMedia: () => ({ matches: prefersDark }) };
    const doc = {
      documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) },
      write: (h: string) => (attrs["written"] = h),
    };
    const ss = { getItem: (k: string) => (k in store ? store[k] : null) };
    new Function("window", "document", "sessionStorage", body)(win, doc, ss);
    return attrs;
  };
  const expected = (search: string, store: Record<string, string>, prefersDark: boolean, hostname = "") => {
    const { skin, fx } = resolveSession(search, store["crfa-skin"] ?? null, hostname);
    const mode = resolveMode(skin, requestedMode(search, store["crfa-theme"] ?? null, prefersDark));
    return {
      "data-skin": skin,
      "data-theme": mode,
      ...(fx ? { "data-fx": fx } : {}),
      // the skin's own stylesheet (bundle.mjs passes its hashed name)
      ...(SKIN_MANIFEST[skin].css ? { written: `<link rel="stylesheet" href="${cssHref(skin)}" />` } : {}),
    };
  };
  const searches = [
    "",
    "?skin=paper",
    "?skin=bogus",
    "?theme=light",
    "?theme=night&skin=paper",
    "?fx=off",
    ...Object.keys(SKINS).flatMap((k) => [
      "?theme=light&skin=" + k,
      "?skin=" + k + "&fx=off",
      "?skin=" + k + "&fx=none",
    ]),
  ];
  const stores: Record<string, string>[] = [
    {},
    { "crfa-theme": "dark" },
    ...Object.keys(SKINS).map((k) => ({ "crfa-skin": k, "crfa-theme": "light" })),
    { "crfa-skin": "bogus" },
  ];
  for (const host of ["", "minard.lsquared.cc", ...Object.keys(HOST_SKINS)])
    for (const search of searches)
      for (const store of stores)
        for (const pd of [false, true])
          test(`pre-paint script ${host || "(no host)"} ${search || "(none)"} ${JSON.stringify(store)} prefersDark=${pd}`, () => {
            expect(prePaint(search, store, pd, host)).toEqual(expected(search, store, pd, host));
          });

  test("every terminal stylesheet rule is scoped to the terminal skin", () => {
    const dir = new URL("../src/styles/skins/terminal/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".css"));
    expect(files.length).toBeGreaterThan(0);
    let rules = 0;
    for (const f of files) {
      const css = readFileSync(new URL(f, dir), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/@import[^;]*;/g, "")
        .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
      // selectors: text before each "{" that is not an at-rule
      for (const m of css.matchAll(/([^{};]+)\{/g)) {
        const sel = m[1].trim();
        if (sel.startsWith("@")) continue;
        for (const one of sel.split(/,(?![^(]*\))/)) {
          rules++;
          expect(`${f}: ${one.trim()}`).toMatch(/:root\[data-skin="terminal"\]/);
        }
      }
    }
    expect(rules).toBeGreaterThan(300);
  });

  test("pre-paint script does not throw without storage or matchMedia", () => {
    const attrs: Record<string, string> = {};
    const doc = { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
    new Function("window", "document", "sessionStorage", body)({ location: { search: "?skin=paper" } }, doc, undefined);
    expect(attrs).toEqual({ "data-skin": "paper", "data-theme": "light" });
  });
});

describe("encodings", () => {
  const pal = palette(false);
  const st = mapStyle("paper", "light");
  test("volume = flowColor; timeBand = rampColor or pal.dot; flat = pal.dot", () => {
    expect(LINE_COLOR.volume.by).toBe("count");
    for (const [n, maxN] of [
      [1, 100],
      [37, 100],
      [100, 100],
      [5, 0],
    ])
      for (const [s, speed] of [
        [-1, 0],
        [3, 350],
      ])
        expect(LINE_COLOR.volume.color({ n, maxN, s, speed }, st)).toBe(flowColor(n, maxN, pal));
    for (const m of [0, 200, 240, 600, 720, 1500]) expect(NODE_COLOR.timeBand.color(m, pal)).toBe(rampColor(m, pal));
    expect(NODE_COLOR.timeBand.color(undefined, pal)).toBe(pal.dot);
    expect(NODE_COLOR.flat.color(300, pal)).toBe(pal.dot);
    expect(rgba(NODE_COLOR.flat.color(undefined, pal))).toEqual(rgba(pal.dot));
  });

  test("stationRadius = stationR; natCityRadius = natCityR", () => {
    for (const n of [0, 1, 10, 250, 3000]) {
      expect(NODE_SIZE.stationRadius.radius(n)).toBe(stationR(n));
      expect(NODE_SIZE.natCityRadius.radius(n)).toBe(natCityR(n));
    }
  });

  test("speedBand: boundaries at 120 / 200 / 300; 0 is untagged", () => {
    const cases: [number, number][] = [
      [0, -1],
      [1, 3],
      [119, 3],
      [120, 2],
      [199, 2],
      [200, 1],
      [249, 1],
      [250, 1],
      [299, 1],
      [300, 0],
      [350, 0],
      [450, 0],
    ];
    for (const [v, b] of cases) expect(speedBand(v)).toBe(b);
    expect(SPEED_BANDS.map((b) => b.label)).toEqual(["300+", "200–299", "120–199", "<120"]);
  });

  test("speedLimit: the skin's band colour by the section's speed, untagged colour at 0", () => {
    const ramp = { bands: ["#000001", "#000002", "#000003", "#000004"], untagged: "#00000F" };
    const style = { pal, speedBands: ramp };
    const c = (speed: number) => LINE_COLOR.speedLimit.color({ n: 10, maxN: 100, s: 0, speed }, style);
    expect(LINE_COLOR.speedLimit.by).toBe("section");
    expect([300, 299, 250, 249, 200, 199, 120, 119, 1, 0].map(c)).toEqual([
      "#000001",
      "#000002",
      "#000002",
      "#000002",
      "#000002",
      "#000003",
      "#000003",
      "#000004",
      "#000004",
      "#00000F",
    ]);
    // the count never matters
    expect(LINE_COLOR.speedLimit.color({ n: 99, maxN: 1, s: 7, speed: 310 }, style)).toBe("#000001");
  });

  test("boxSide: a square of the circle's area (side = r * sqrt(pi))", () => {
    for (const r of [0, 1.5, 2, 7.3, 26]) {
      expect(boxSide(r)).toBeCloseTo(r * Math.sqrt(Math.PI), 12);
      expect(boxSide(r) ** 2).toBeCloseTo(Math.PI * r * r, 9);
    }
  });
});
