// First-paint transfer budget (docs/THIN_CLIENT.md, M16): the phase-1 data files
// (see the load phases at the top of src/data.ts) must stay within the budgets below (brotli).
// The set comes from data.ts's URL constants, the sizes from the committed
// web/public/assets/*.br files (what is transferred), so a field moved between
// pack files is measured without editing this test.
import { expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IN_MAP_URL, OUT_MAP_URL, OUTLINE_URL, SHARED_URL } from "../src/data";

// M16 in docs/THIN_CLIENT.md. The one place the budget is defined.
// 2026-12-17: 850 -> 750 with the backdrop network in its own file (686.1 KB), after the first map.
const FIRST_PAINT_BUDGET_KB = 750;
// A visit that starts from a starter file: 152.9 KB for 广州 (2026-12-17:
// 290 -> 175 with the backdrop network in its own file, from 257.8 KB).
const STARTER_BUDGET_KB = 175;

const kb = (n: number) => (n / 1024).toFixed(1) + " KB";
const brSize = (url: string) => statSync(fileURLToPath(new URL(`../public/${url}.br`, import.meta.url))).size;

function report(label: string, urls: string[]): number {
  const sizes = urls.map((u) => ({ u, n: brSize(u) }));
  const total = sizes.reduce((s, f) => s + f.n, 0);
  for (const f of sizes) console.log(`  ${f.u}.br: ${kb(f.n)}`);
  console.log(`${label}: ${kb(total)}`);
  return total;
}

// Since the starter files (2026-12-16, docs/PACK_FORMAT.md "Starter files") a
// visit on a city with a starter paints from that file and the outline, and
// fetches shared + out-map after it; every other visit (another ?city=, an
// inbound, national or schematic start) still paints from the full phase 1,
// so both are gated.
test("first paint (phase 1: shared + out-map + outline) is within the M16 budget", () => {
  const total = report("first-paint brotli total", [SHARED_URL, OUT_MAP_URL, OUTLINE_URL]);
  // Informational: the persisted-inbound worst case loads the in-map as well.
  report("worst case, persisted inbound (not gated)", [SHARED_URL, OUT_MAP_URL, IN_MAP_URL, OUTLINE_URL]);
  const budget = FIRST_PAINT_BUDGET_KB * 1024;
  if (total > budget) {
    throw new Error(
      `first-paint transfer ${kb(total)} exceeds the M16 budget of ${FIRST_PAINT_BUDGET_KB} KB brotli ` +
        `(over by ${kb(total - budget)}); see docs/THIN_CLIENT.md M16 and the phase list in src/data.ts`,
    );
  }
  expect(total).toBeLessThanOrEqual(budget);
});

test("first paint from each starter file (starter + outline) is within its budget", () => {
  const dir = fileURLToPath(new URL("../public/assets", import.meta.url));
  const starters = readdirSync(dir).filter((f) => /^atlas-v2-starter-.*\.br$/.test(f));
  expect(starters.length).toBeGreaterThan(0);
  for (const f of starters) {
    const total = report(`first paint with ${f}`, [`assets/${f.slice(0, -3)}`, OUTLINE_URL]);
    expect(total).toBeLessThanOrEqual(STARTER_BUDGET_KB * 1024);
  }
});
