// First-paint transfer budget (docs/THIN_CLIENT.md, M16): the phase-1 data files
// (see the load phases at the top of src/data.ts) must stay within 1.1 MB brotli.
// The set comes from data.ts's URL constants, the sizes from the committed
// web/public/assets/*.br files (what is transferred), so a field moved between
// pack files is measured without editing this test.
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IN_MAP_URL, OUT_MAP_URL, OUTLINE_URL, SHARED_URL } from "../src/data";

// M16 in docs/THIN_CLIENT.md. The one place the budget is defined.
const FIRST_PAINT_BUDGET_KB = 1100;

const kb = (n: number) => (n / 1024).toFixed(1) + " KB";
const brSize = (url: string) => statSync(fileURLToPath(new URL(`../public/${url}.br`, import.meta.url))).size;

function report(label: string, urls: string[]): number {
  const sizes = urls.map((u) => ({ u, n: brSize(u) }));
  const total = sizes.reduce((s, f) => s + f.n, 0);
  for (const f of sizes) console.log(`  ${f.u}.br: ${kb(f.n)}`);
  console.log(`${label}: ${kb(total)}`);
  return total;
}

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
