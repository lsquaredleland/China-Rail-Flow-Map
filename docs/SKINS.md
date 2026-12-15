# Skins

**Status:** current (2026-12-13). Decision record for how the site can have
more than one look over one data model.

A skin is a look: colours, line style, marker shape, fonts, panel styling and
screen effects. Two exist: `paper` (the original, light and dark) and
`terminal` (a dark vector-terminal look).

## Rules

1. **Skins are presentation only.** The pack holds the facts (sections, trains,
   counts, speeds). A skin chooses how to draw them and never adds or changes
   a fact. A new fact a skin wants to show is a new pack column that every
   skin may use (`lib/skin/encodings.ts`), not skin code. This follows the
   dumb-client rule in `docs/THIN_CLIENT.md`.
2. **`lib/skin` is the only place skins differ.** The skin manifest
   (`web/src/lib/skin/manifest.ts`) is the one list of skins: per skin its
   only mode (or both), default screen effect, stylesheet files and the hosts
   that start in it. Each skin's look is one file in `web/src/lib/skin/skins/`,
   declaring whether it offers the schematic geometry toggle and a
   `build(mode)` that returns a `MapStyle`. Map layers, labels, the legend and panels read the
   `MapStyle`; they never test a skin id. Panel styling lives in the skin's
   stylesheet (see "CSS" below).
3. **A page load is resolved in one function.** `resolveSession(search,
   storedSkin)` gives the skin, the screen effect and the geometry, fixed for
   the page's life; `requestedMode` gives the starting light or dark mode. The
   pre-paint script in `web/index.template.html` mirrors both so the first
   paint is already right, and a test runs both on the same inputs. Its skin
   tables are not hand-written: `bundle.mjs` generates them from the manifest
   (`lib/skin/prepaint.ts`) in place of `/*__SKIN_TABLES__*/`, before the CSP
   hashes are taken, and the test fills them in the same way.
4. **Paper stays as it is.** A change to the seam must leave paper
   pixel-identical (screenshot gate: `web/tools/shots`, light and dark).

## URL parameters

| Parameter | Values | Effect |
|---|---|---|
| `?skin=` | `paper`, `terminal` | The skin; kept for the browser session (`crfa-skin`). Unknown values are paper. |
| `?theme=` | `light`/`day`, `dark`/`night` | The requested mode; a single-mode skin ignores it. |
| `?fx=off` | `off`, `none` | Turns off the skin's screen effect (terminal: the CRT look). |
| `?geom=octi` | `octi` | Draws the octilinear schematic (`docs/OCTI.md`) instead of real track. |

## CSS

Paper's stylesheets (`web/src/styles/*.css`, one file per component, in
`CSS_ORDER` in `bundle.mjs`) are inlined in the page. A skin's own stylesheet is the
folder `web/src/styles/skins/<id>/`, joined in the manifest's `css` order into
one hashed `dist/assets/<id>.<hash8>.css` that the pre-paint script loads only
when that skin is active. The build fails if the folder has a `.css` file its
list leaves out (or the list names a missing file), or if a folder there
belongs to no skin with `css`. Every rule is scoped to `:root[data-skin="<id>"]`
so it can't change paper.

## Adding a skin

1. **The manifest**: add an entry to `SKIN_MANIFEST` in
   `web/src/lib/skin/manifest.ts` (`mode`, `fx`, `css`, `hosts`). Its key is the
   skin id (`[a-z][a-z0-9]*`); `SkinId`, `SKINS`, `HOST_SKINS` and the
   pre-paint tables follow from it.
2. **The skin file**: `web/src/lib/skin/skins/<id>.ts` exporting a `SkinLook`
   (`offersGeom`, `build(mode)`), listed in `LOOKS` in `registry.ts`. The
   typecheck fails until it is, since `LOOKS` is keyed by `SkinId`.
3. **The CSS folder** (if `css` is not null): `web/src/styles/skins/<id>/`,
   every rule scoped to `:root[data-skin="<id>"]`, its files listed in order in
   the manifest's `css`.

## Hosting

One build serves every host; the hostname picks the skin a visit starts in
(the manifest's `hosts`, read as `HOST_SKINS`: `terminal.lsquared.cc` starts in
`terminal`, every other host in `paper`), and `?skin=` still overrides it. Setup and the reasoning are in
`docs/HOSTING.md`.
