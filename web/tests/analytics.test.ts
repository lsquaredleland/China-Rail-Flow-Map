// Analytics (src/lib/analytics.ts): commands queue from page start, the script
// is fetched only when loadAnalytics is called, and only on production hosts.
import { afterEach, expect, test } from "bun:test";
import { initAnalytics, loadAnalytics, track } from "../src/lib/analytics";

const g = globalThis as Record<string, unknown>;
const saved = { window: g["window"], document: g["document"] };
afterEach(() => Object.assign(g, saved));

function page(hostname: string) {
  const scripts: { src?: string }[] = [];
  const win: { location: { hostname: string }; dataLayer?: ArrayLike<unknown>[]; gtag?: unknown } = {
    location: { hostname },
  };
  g["window"] = win;
  g["document"] = { createElement: () => ({}), head: { appendChild: (s: { src?: string }) => scripts.push(s) } };
  return { win, scripts };
}

test("off the production hosts nothing is queued or fetched", () => {
  const { win, scripts } = page("localhost");
  initAnalytics();
  track("x");
  loadAnalytics();
  expect(win.dataLayer).toBeUndefined();
  expect(scripts).toEqual([]);
});

test("the visit and early events queue in order; the script is fetched later, once", () => {
  const { win, scripts } = page("minard.lsquared.cc");
  initAnalytics();
  track("origin_select", { city: "Beijing" });
  expect(scripts).toEqual([]);
  expect(win.dataLayer!.map((c) => c[0])).toEqual(["js", "config", "event"]);
  loadAnalytics();
  loadAnalytics();
  expect(scripts.length).toBe(1);
  expect(scripts[0].src).toStartWith("https://www.googletagmanager.com/gtag/js?id=G-");
});
