# Skins

**Status:** current (2026-12-12). Decision record for how the site can have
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
2. **`lib/skin` is the only place skins differ.** Each skin is one file in
   `web/src/lib/skin/skins/`, declaring its modes, default screen effect,
   whether it offers the schematic geometry toggle, and a `build(mode)` that
   returns a `MapStyle`. Map layers, labels, the legend and panels read the
   `MapStyle`; they never test a skin id. Panel styling lives in the skin's
   stylesheet (see "CSS" below).
3. **A page load is resolved in one function.** `resolveSession(search,
   storedSkin)` gives the skin, the screen effect and the geometry, fixed for
   the page's life; `requestedMode` gives the starting light or dark mode. The
   pre-paint script in `web/index.template.html` mirrors both so the first
   paint is already right, and a test runs both on the same inputs.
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

Paper's stylesheets are inlined in the page. A skin's stylesheet is scoped to
`:root[data-skin="<id>"]` so it can't change paper. The terminal stylesheet is
loaded only when that skin is active.

## Hosting

One build serves every host; the hostname picks the skin a visit starts in
(`HOST_SKINS`: `terminal.lsquared.cc` starts in `terminal`, every other host in
`paper`), and `?skin=` still overrides it. Setup and the reasoning are in
`docs/HOSTING.md`.
