/* The skin registry and the memoised style lookup.

   Two independent axes, plus the session's screen effect:
     skin  the look (presentation only);
     mode  light / dark, as chosen by the day/night toggle;
     fx    the screen effect (resolveSession: the skin's default unless ?fx=off).
   A skin declares the modes it supports; resolveMode maps an unsupported
   request onto the skin's default (a dark-only skin ignores "light").

   mapStyle(skin, mode, fx) is memoised: the same resolved triple always
   returns the same object, so layer caches and deck updateTriggers may key on
   identity. Callers must not mutate it (its objects are frozen; its arrays,
   such as the RGBA tuples, are shared and must be treated as read-only). */
import { SKIN_MANIFEST } from "./manifest";
import { PAPER } from "./skins/paper";
import { TERMINAL } from "./skins/terminal";
import type { Fx, MapStyle, Mode, SkinDef, SkinId, SkinLook } from "./types";

/* Each manifest skin's look (its file in skins/); typed by SkinId, so a
   skin added to the manifest fails the typecheck until it is listed here. */
const LOOKS: Readonly<Record<SkinId, SkinLook>> = { paper: PAPER, terminal: TERMINAL };

// Object.keys is typed string[]; SKIN_MANIFEST is keyed by SkinId.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const SKIN_IDS = Object.keys(SKIN_MANIFEST) as SkinId[];

/** Every skin by id: its manifest entry (modes, screen effect) plus its look. */
// Object.fromEntries is typed by string keys; the entries cover every SkinId.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
export const SKINS: Readonly<Record<SkinId, SkinDef>> = Object.fromEntries(
  SKIN_IDS.map((id): [SkinId, SkinDef] => {
    const { mode, fx } = SKIN_MANIFEST[id];
    return [id, { id, modes: mode ? [mode] : ["light", "dark"], defaultMode: mode ?? "light", fx, ...LOOKS[id] }];
  }),
) as Record<SkinId, SkinDef>;

/** The skin used when nothing else selects one. */
export const DEFAULT_SKIN: SkinId = "paper";

/** Hosts whose default skin is not DEFAULT_SKIN (docs/HOSTING.md): one build
    serves every host, and the hostname only picks the skin a visit starts in.
    From the manifest's `hosts`, as is the pre-paint script's HOSTS table. */
export const HOST_SKINS: Readonly<Record<string, SkinId>> = Object.fromEntries(
  SKIN_IDS.flatMap((id) => SKIN_MANIFEST[id].hosts.map((h): [string, SkinId] => [h, id])),
);

/** The default skin on `hostname`. */
export function hostSkin(hostname: string): SkinId {
  return Object.prototype.hasOwnProperty.call(HOST_SKINS, hostname) ? HOST_SKINS[hostname] : DEFAULT_SKIN;
}

/** The mode a skin actually draws for a requested mode: the request when the
    skin supports it, else the skin's default (e.g. a dark-only skin). */
export function resolveMode(skin: SkinId, requested: Mode): Mode {
  const def = SKINS[skin];
  return def.modes.includes(requested) ? requested : def.defaultMode;
}

function isSkinId(s: string | null | undefined): s is SkinId {
  return !!s && Object.prototype.hasOwnProperty.call(SKINS, s);
}

/** A skin id from untrusted text (`?skin=`, storage): a registered id as is,
    anything else (unknown, empty, null) `fallback` (the default skin). */
export function parseSkin(s: string | null | undefined, fallback: SkinId = DEFAULT_SKIN): SkinId {
  return isSkinId(s) ? s : fallback;
}

/** True when the skin supports both modes, i.e. the day/night toggle applies. */
export function skinHasModeToggle(skin: SkinId): boolean {
  return SKINS[skin].modes.length > 1;
}

/** True when the skin's toolbar offers the real / schematic geometry toggle. */
export function skinOffersGeom(skin: SkinId): boolean {
  return SKINS[skin].offersGeom;
}

const memo = new Map<string, MapStyle>();

/* Freezes the style's objects but not its arrays: the RGBA tuples are the
   shared rgba() cache entries that layers already pass to deck as is. */
function freezeDeep<T extends object>(o: T): T {
  for (const v of Object.values(o))
    if (v && typeof v === "object" && !Array.isArray(v) && !Object.isFrozen(v)) freezeDeep(v);
  return Object.freeze(o);
}

/** The resolved style of `skin` in `mode` with the screen effect `fx` (the
    skin's own by default). An unsupported mode resolves to the skin's
    default. Memoised: the same resolved triple returns the same object. */
export function mapStyle(skin: SkinId, mode: Mode, fx: Fx = SKINS[skin].fx): MapStyle {
  const m = resolveMode(skin, mode);
  const key = skin + "|" + m + "|" + (fx ?? "");
  let st = memo.get(key);
  if (!st) {
    st = freezeDeep({ skin, mode: m, fx, key, ...SKINS[skin].build(m) });
    memo.set(key, st);
  }
  return st;
}
