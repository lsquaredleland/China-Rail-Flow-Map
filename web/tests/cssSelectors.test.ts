// Every class, id and element a stylesheet names must be one the app can
// render: it appears in src/ (TS/TSX, as a whole word) or the page template.
// A class built at runtime from a literal prefix ("is-" + state, `at-${h}`)
// counts when that prefix appears in the sources. This catches the rules a
// removed or renamed component leaves behind; it cannot see a name that is
// still mentioned somewhere but never rendered (docs/DECISIONS.md, CSS).
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const web = new URL("..", import.meta.url).pathname;
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const css = walk(join(web, "src/styles")).filter((f) => f.endsWith(".css"));
const src =
  walk(join(web, "src"))
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n") + readFileSync(join(web, "index.template.html"), "utf8");

// Literal fragments that end in "-" (the prefix of a runtime-built class).
const prefixes = new Set([...src.matchAll(/[\s"'`]([a-z][\w-]*-)(?=["'`]|\$\{)/g)].map((m) => m[1]));
const word = (n: string) => new RegExp(`(^|[^\\w-])${n.replace(/-/g, "\\-")}($|[^\\w-])`).test(src);

/** The names one stylesheet uses: `.class`, `#id` and element selectors. */
function names(text: string): Set<string> {
  const out = new Set<string>();
  const body = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  for (const m of body.matchAll(/([^{};]+)\{/g)) {
    const sel = m[1].trim();
    if (sel.startsWith("@")) continue;
    // drop attribute selectors, strings and pseudo-elements; keep pseudo-class arguments
    const s = sel
      .replace(/\[[^\]]*\]/g, "")
      .replace(/:(lang|nth-[\w-]+)\([^)]*\)/g, " ")
      .replace(/::?[\w-]+(?![\w(-])/g, " ")
      .replace(/::?[\w-]+\(/g, "(");
    for (const k of s.matchAll(/([.#]?)(-?[A-Za-z_][\w-]*)/g)) {
      if (k[1]) out.add(k[1] + k[2]);
      else out.add(k[2].toLowerCase());
    }
  }
  return out;
}

describe("stylesheets name only what the app renders", () => {
  for (const f of css) {
    const rel = f.slice(web.length);
    test(rel, () => {
      const missing = [...names(readFileSync(f, "utf8"))].filter((n) => {
        if (n.startsWith(".") || n.startsWith("#")) {
          const bare = n.slice(1);
          return !word(bare) && ![...prefixes].some((p) => bare.startsWith(p) && bare.length > p.length);
        }
        // an element: rendered as JSX, in an HTML string, or the page's own
        return !new RegExp(`<${n}[\\s>/]`).test(src) && !src.includes(`createElement("${n}")`);
      });
      expect(missing).toEqual([]);
    });
  }
});
