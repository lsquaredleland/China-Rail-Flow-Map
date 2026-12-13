/* Who this page load is: its skin, screen effect and geometry, fixed for the
   page's life, and the mode it starts in. Pure functions of the URL query,
   the stored choices and the hostname; useUrlState calls them with the real window and
   storage. The skins' modes, effects and hosts come from the manifest
   (manifest.ts, via registry.ts). The pre-paint script in index.template.html
   mirrors these functions, with its skin tables generated from the same
   manifest (prepaint.ts), so the first paint already has the right data-skin,
   data-theme and data-fx (a test runs both on the same inputs). */
import { SKINS, hostSkin, parseSkin } from "./registry";
import type { Fx, Geom, Mode, SkinId } from "./types";

export interface Session {
  readonly skin: SkinId;
  readonly fx: Fx;
  readonly geom: Geom;
}

/** The session from the query (`?skin=`, `?fx=off`, `?geom=octi`), the skin
    stored for this browser session (`crfa-skin`) and the hostname. `?skin=`
    wins over the stored skin; with neither (or an unknown one) the skin is
    the host's default (hostSkin). The skin's own screen effect applies unless
    `?fx=off` (or `none`). */
export function resolveSession(search: string, storedSkin: string | null, hostname = ""): Session {
  const q = new URLSearchParams(search);
  const sk = q.get("skin");
  const skin = parseSkin(sk === null ? storedSkin : sk, hostSkin(hostname));
  const fxParam = q.get("fx");
  const fx = fxParam === "off" || fxParam === "none" ? null : SKINS[skin].fx;
  const geom: Geom = q.get("geom") === "octi" ? "octi" : "real";
  return { skin, fx, geom };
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
