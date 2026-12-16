/* Google Analytics 4. It loads only on the production hosts (one GA stream;
   GA records the hostname with every page view, so the two hosts can be told
   apart in reports), so local builds, tests and preview deployments send
   nothing and track() is a no-op there. A Measurement ID is public (it ships
   in every page). */

const GA_ID = "G-Z5R7L1HYS1";
const PROD_HOSTS = ["minard.lsquared.cc", "terminal.lsquared.cc"];

type Gtag = (...args: unknown[]) => void;
type Params = Record<string, string | number | boolean>;

/** Start the command queue: the visit and every event are kept from here on,
    and gtag.js sends them once loadAnalytics has fetched it. */
export function initAnalytics(): void {
  if (!PROD_HOSTS.includes(window.location.hostname)) return;
  const dataLayer: unknown[] = (window.dataLayer = window.dataLayer || []);
  // gtag.js reads the `arguments` object, not an array.
  const gtag: Gtag = function () {
    dataLayer.push(arguments);
  };
  window.gtag = gtag;
  gtag("js", new Date());
  gtag("config", GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false });
}

let loaded = false;

/** Fetch gtag.js (about 160 KB), once. Called when the map is up or has failed,
    so the download does not compete with the first map's data (owner decision). */
export function loadAnalytics(): void {
  if (loaded || !window.gtag) return;
  loaded = true;
  const s = document.createElement("script");
  s.async = true;
  s.fetchPriority = "low";
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`;
  document.head.appendChild(s);
}

/** Send one GA4 event; a no-op without a Measurement ID. */
export function track(name: string, params?: Params): void {
  const g = window.gtag;
  if (g) g("event", name, params ?? {});
}

/** A handler that sends one event, then runs `fn`. */
export function tracked(name: string, params: Params, fn: () => void): () => void {
  return () => {
    track(name, params);
    fn();
  };
}
