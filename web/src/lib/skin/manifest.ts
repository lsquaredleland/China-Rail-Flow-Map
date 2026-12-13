/* The skin manifest: the one list of skins and what both the app and the
   build need to know about each. Plain data, no app imports, so bundle.mjs
   can load it on its own. Derived from it:
     SkinId (types.ts), SKINS and HOST_SKINS (registry.ts);
     the pre-paint script's SKINS and HOSTS tables (prepaint.ts, written into
     index.template.html by bundle.mjs);
     one hashed stylesheet per skin with `css` (bundle.mjs, from
     src/styles/skins/<id>/ in this order; the build fails if that folder
     has a .css file the list leaves out).
   The skin's look (build(), offersGeom) is its file in skins/. See
   docs/SKINS.md "Adding a skin". */
import type { Fx, Mode } from "./types";

interface SkinEntry {
  /** The skin's only mode, or null when it has both (light by default). */
  readonly mode: Mode | null;
  /** The screen effect the skin draws unless the URL turns it off. */
  readonly fx: Fx;
  /** Its stylesheet files in src/styles/skins/<id>/, in order; null for none. */
  readonly css: readonly string[] | null;
  /** The hosts a visit starts in this skin on (docs/HOSTING.md). */
  readonly hosts: readonly string[];
}

export const SKIN_MANIFEST = {
  paper: { mode: null, fx: null, css: null, hosts: [] },
  terminal: {
    mode: "dark",
    fx: "crt",
    css: [
      "tokens.css",
      "base.css",
      "chrome.css",
      "panel.css",
      "timeline.css",
      "departures.css",
      "phone.css",
      "crt.css",
    ],
    hosts: ["terminal.lsquared.cc"],
  },
} as const satisfies Readonly<Record<string, SkinEntry>>;
