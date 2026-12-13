/* Who this page load is: its skin, fixed for the page's life, and the mode
   it starts in. Pure functions of the URL query and
   the stored choices; useUrlState calls them with the real window and
   storage. The pre-paint script in index.template.html mirrors them so the
   first paint already has the right data-skin and data-theme (a test
   runs both on the same inputs). */
import { parseSkin } from "./registry";
import type { Mode, SkinId } from "./types";

export interface Session {
  readonly skin: SkinId;
}

/** The session from the query (`?skin=`) and the
    skin stored for this browser session (`crfa-skin`). `?skin=` wins over the
    stored skin; an unknown skin is the default. */
export function resolveSession(search: string, storedSkin: string | null): Session {
  const q = new URLSearchParams(search);
  const sk = q.get("skin");
  const skin = parseSkin(sk === null ? storedSkin : sk);
  return { skin };
}

/** The mode asked for: `?theme=` (dark/night, light/day), else the stored
    `crfa-theme`, else the system preference. The skin may override it
    (resolveMode). */
export function requestedMode(search: string, storedTheme: string | null, prefersDark: boolean): Mode {
  const p = new URLSearchParams(search).get("theme");
  if (p === "dark" || p === "night") return "dark";
  if (p === "light" || p === "day") return "light";
  if (storedTheme === "dark" || storedTheme === "light") return storedTheme;
  return prefersDark ? "dark" : "light";
}
