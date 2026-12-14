/* The train ferry: which polylines of a set are the ferry corridor and
   where their water leg is. Both are pack facts (shared `ferry`, the
   pipeline's `cn::ferry`); this only cuts the polylines at the shipped steps. */
import type { DecodedSet } from "../types";

/** True when polyline `s` of `set` is a ferry corridor polyline. */
export function isFerrySection(set: Pick<DecodedSet, "ferry">, s: number): boolean {
  return set.ferry.has(s);
}

interface FerryPiece {
  /** Section index. */
  s: number;
  /** Flat [lon, lat, lon, lat, ...]. */
  pts: number[];
}

/** Splits every ferry polyline of `set` into overland pieces and the water
    leg at the shipped water steps, in the pack's order (the canvas "landOnly"/"waterOnly" rule). */
export function splitFerry(set: Pick<DecodedSet, "pts" | "off" | "len" | "ferry">): {
  landPieces: FerryPiece[];
  waterPieces: FerryPiece[];
} {
  const landPieces: FerryPiece[] = [];
  const waterPieces: FerryPiece[] = [];
  for (const [s, water] of set.ferry) {
    const off = set.off[s];
    const count = set.len[s];
    const isWater = new Set(water);
    let cur: number[] = [];
    for (let i = 0; i < count; i++) {
      const lon = set.pts[off + i * 2];
      const lat = set.pts[off + i * 2 + 1];
      if (isWater.has(i)) {
        if (cur.length >= 4) landPieces.push({ s, pts: cur });
        cur = [];
        waterPieces.push({ s, pts: [set.pts[off + (i - 1) * 2], set.pts[off + (i - 1) * 2 + 1], lon, lat] });
      }
      cur.push(lon, lat);
    }
    if (cur.length >= 4) landPieces.push({ s, pts: cur });
  }
  return { landPieces, waterPieces };
}
