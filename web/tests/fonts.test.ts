// The self-hosted fonts (src/styles/fonts.css, written by
// scripts/fonts/build_fonts.py) are subsets: every CJK character the pack or
// the UI can show must fall in a Noto Sans SC face's unicode-range, or it
// draws in the device's fallback face. When this fails (the pack gained a
// name, the copy a character), rerun `just fonts`.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

const css = readFileSync("src/styles/fonts.css", "utf8");
const faces = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => m[1]);
const prop = (face: string, k: string): string | undefined => new RegExp(`${k}:\\s*([^;]+);`).exec(face)?.[1];
const family = (face: string) => prop(face, "font-family")?.replace(/"/g, "");
const ranges = (face: string): [number, number][] =>
  (prop(face, "unicode-range") ?? "").split(",").map((r) => {
    const [a, b] = r.trim().slice(2).split("-");
    return [parseInt(a, 16), parseInt(b ?? a, 16)];
  });
const isCjk = (cp: number) => (cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || cp >= 0x20000;
const noto = faces.filter((f) => family(f) === "Noto Sans SC").flatMap(ranges);
const covered = (cp: number) => noto.some(([a, b]) => cp >= a && cp <= b);

/** Code points in `text`, string escapes (\uXXXX, \u{X}) included, as the generator reads them. */
const codePoints = (text: string): number[] => [
  ...[...text].map((c) => c.codePointAt(0)!),
  ...[...text.matchAll(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g)].map((m) => parseInt(m[1] ?? m[2], 16)),
];
// Escapes that are not text: the bounds of a regex range (departures/helpers.ts
// /[\u4e00-\u9fff]/; Noto Sans SC has no U+9FFF, so the generator drops it).
const NOT_TEXT = new Set([0x9fff]);
const uncovered = (cps: Iterable<number>) =>
  [...new Set([...cps].filter((cp) => isCjk(cp) && !covered(cp) && !NOT_TEXT.has(cp)))]
    .map((cp) => String.fromCodePoint(cp))
    .join("");

const uiFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return uiFiles(p);
    return /\.(tsx?|css)$/.test(n) && p !== join("src", "styles", "fonts.css") ? [p] : [];
  });

describe("self-hosted fonts", () => {
  test("Inter, Noto Sans SC and Share Tech Mono each have a face, and every face's file is shipped", () => {
    expect(new Set(faces.map(family))).toEqual(new Set(["Inter", "Noto Sans SC", "Share Tech Mono"]));
    for (const f of faces) {
      const file = /url\("fonts\/([^"]+)"\)/.exec(f)?.[1];
      expect(file !== undefined && existsSync(`public/fonts/${file}`)).toBe(true);
    }
  });

  test("every CJK character in the pack is in a Noto Sans SC subset (stale: rerun `just fonts`)", () => {
    const cps = readdirSync("public/assets")
      .filter((n) => n.endsWith(".json.br"))
      .flatMap((f) => codePoints(brotliDecompressSync(readFileSync(`public/assets/${f}`)).toString()));
    expect(uncovered(cps)).toBe("");
  });

  test("every CJK character in the UI source and template is in a Noto Sans SC subset (stale: rerun `just fonts`)", () => {
    const cps = [...uiFiles("src"), "index.template.html"].flatMap((f) => codePoints(readFileSync(f, "utf8")));
    expect(cps.some(isCjk)).toBe(true);
    expect(uncovered(cps)).toBe("");
  });
});
