/* City labels and the origin diamond, drawn with Canvas 2D onto the existing
   transparent `#map` canvas (D5): the same text engine and `placeLabels` as
   the former Canvas renderer, so placement is unchanged;
   glyph anti-aliasing is softer on a transparent canvas (C21). The canvas
   also stays the pointer-capturing element (D17). */
import { stationT } from "../../../lib/camera";
import { dotPlaces, splitRadius } from "../../../lib/closeups";
import { placeLabels } from "../../../lib/labels";
import { isTrainShown } from "../../../lib/mapModel";
import { natMotion, natState } from "../../../lib/national";
import { stationZoomK } from "../../../lib/palette";
import type { CloseupLabel, LabelPoint } from "../../../lib/labels";
import type { MapStyle } from "../../../lib/skin";
import { closeupOf } from "../closeup";
import { fillText } from "./fx/canvasText";
import type { Closeup } from "../closeup";
import type { MapCtx } from "../context";
import { nationalLabelPoints, LABEL_TRAINS_PER_UNIT } from "./layers/national";
import { glowOf, shownTrains } from "./layers/trains";

const scratch = natMotion();

/** Builds a Canvas 2D font string from the resolved style. */
const fontOf = (style: MapStyle, fs: number, weight: string) => weight + " " + fs + "px " + style.font.family;

/** A label's text as drawn: in capitals when the style says so (font.caps). */
const cased = (style: MapStyle, text: string) => (style.font.caps ? text.toUpperCase() : text);

/** Re-measures every cached label width with the faces loaded now (a web font
    finished loading); true when a width changed, so the labels need a redraw.
    Measuring draws nothing, so a load that changes no label costs no frame. */
export function remeasureLabels(M: MapCtx): boolean {
  const ctx = M.canvasRef.current?.getContext("2d");
  if (!ctx) return false;
  const style = M.P.current.style;
  const cache = M.S.current.labelWidthCache;
  let changed = false;
  for (const [key, w] of cache) {
    // the key is text|fs|weight (see drawLabelsOverlay)
    const j = key.lastIndexOf("|");
    const i = key.lastIndexOf("|", j - 1);
    ctx.font = fontOf(style, Number(key.slice(i + 1, j)), key.slice(j + 1));
    const tw = ctx.measureText(cased(style, key.slice(0, i))).width;
    if (tw !== w) {
      cache.set(key, tw);
      changed = true;
    }
  }
  return changed;
}

/** Clears the overlay and draws labels + origin diamond for the current view. */
export function drawLabelsOverlay(M: MapCtx) {
  const { S, P, canvasRef, points } = M;
  const canvas = canvasRef.current;
  const cur = P.current.cur;
  if (!canvas || !cur) return;
  const st = S.current;
  const w = Math.round(st.W * st.DPR);
  const h = Math.round(st.H * st.DPR);
  // resize() already sizes the canvas; assigning width clears it, so only on a mismatch.
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const style = P.current.style;
  const ink = style.ink;
  ctx.setTransform(st.DPR, 0, 0, st.DPR, 0, 0);
  ctx.clearRect(0, 0, st.W, st.H);
  const national = P.current.national;
  ctx.textBaseline = "middle";
  const nothingToName = national && (!P.current.showLabels || !st.natCities);
  const sk = stationT(st.view, st.fitScale);
  const lit = national ? [] : st.unlitCities ? points().filter((c) => !st.unlitCities!.has(c.idx)) : points();
  const cu = national ? null : closeupOf(M);
  const labels = nothingToName
    ? []
    : placeLabels(
        national ? nationalLabelPoints(P.current.atlas, st.natCities!) : lit,
        st.view,
        st.W,
        st.H,
        (text, fs, weight) => {
          ctx.font = fontOf(style, fs, weight);
          const key = text + "|" + fs + "|" + weight;
          let tw = st.labelWidthCache.get(key);
          if (tw === undefined) {
            tw = ctx.measureText(cased(style, text)).width;
            st.labelWidthCache.set(key, tw);
          }
          return tw;
        },
        {
          origin: national ? null : { zh: cur.o.zh, en: cur.en, pt: cur.o.pt },
          radius: national ? (n) => style.enc.natNodeSize.radius(n * LABEL_TRAINS_PER_UNIT) : undefined,
          panelDest: P.current.panelDest ?? null,
          showDest: P.current.showLabels,
          fitScale: st.fitScale,
          sk,
          closeups: cu ? closeupLabels(cu, cur.o.zh, P.current.panelDest ?? null, lit, sk, style) : undefined,
        },
      );
  for (const { box, style: lStyle, text, x, y, align } of labels) {
    ctx.font = fontOf(style, lStyle.fs, lStyle.weight);
    if (lStyle.isBoxed) {
      ctx.fillStyle = ink.labelBox.css;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.strokeStyle = ink.labelBoxEdge.css;
      ctx.lineWidth = 1;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = ink.labelBoxText.css;
    } else {
      ctx.fillStyle = ink.labelHalo.css;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = ink.label.css;
    }
    ctx.textAlign = align;
    fillText(ctx, style.fx, cased(style, text), x, y, lStyle.fs);
  }
  if (national) {
    drawNationalTags(M, ctx, style);
    return;
  }
  drawTrainTags(M, ctx, style);
  // The origin's diamond, on each of its stations while it splits; its disc is a deck layer (P1b.3).
  for (const p of dotPlaces([cur.o.pt[0], cur.o.pt[1]], cu?.byCity.get(cur.o.zh), cu?.k ?? 0)) {
    ctx.save();
    ctx.translate(M.X(p.pos[0]), M.Y(p.pos[1]));
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = ink.originMark.css;
    ctx.fillRect(-2.2, -2.2, 4.4, 4.4);
    ctx.restore();
  }
}

/** Computes close-up station labels and skipped city names using `style`'s node-size encoding.
    Every split city (the origin, the selected city, the lit cities) drops its own label;
    once fully split its stations are named, the origin's and the selected city's boxed.
    Mid-split none are, so no label rides a moving dot. */
function closeupLabels(
  cu: Closeup,
  originZh: string,
  pd: LabelPoint | null,
  lit: LabelPoint[],
  sk: number,
  style: MapStyle,
) {
  const skip = new Set<string>();
  const stations: CloseupLabel[] = [];
  const add = (zh: string, off: (f: number) => number, boxed: boolean) => {
    const list = cu.byCity.get(zh);
    if (!list || skip.has(zh)) return;
    skip.add(zh);
    if (cu.k < 1) return;
    const f = 1 / Math.sqrt(list.length);
    for (const s of list) stations.push({ zh: s.zh, en: s.en, pt: s.pt, off: off(f), boxed });
  };
  const grown = (c: LabelPoint) =>
    style.enc.nodeSize.radius(c.trains) * stationZoomK(style.enc.nodeSize.radius(c.trains), sk);
  add(originZh, () => 13, true);
  if (pd) add(pd.zh, (f) => splitRadius(grown(pd), f) + 5, true);
  for (const c of lit) add(c.zh, (f) => splitRadius(grown(c), f) + 2, false);
  return { skip, stations };
}

/** Draws the hovered / selected / isolated train's code tag above its dot using `style`
    (same visibility rules as the dot layer). */
function drawTrainTags(M: MapCtx, ctx: CanvasRenderingContext2D, style: MapStyle) {
  const { S, P } = M;
  const st = S.current;
  if (!st.animEnabled) return;
  const tl = M.activeTimeline();
  if (!tl) return;
  const iso = P.current.isolatedTrainCode;
  const hov = st.hover && st.hover.kind === "train" ? st.hover.train.code : null;
  const sel = P.current.selectedTrainCode;
  if (!iso && !hov && !sel) return;
  const shown = shownTrains(M.activeTrainsAt(tl, st.animTime), (c) => isTrainShown(P.current, st, st.animTime, c), iso);
  for (const tr of shown) {
    const isIsolated = iso === tr.code;
    if (!(isIsolated || hov === tr.code || sel === tr.code)) continue;
    const px = M.X(tr.lon);
    const py = M.Y(tr.lat);
    if (px < -20 || px > st.W + 20 || py < -20 || py > st.H + 20) continue;
    paintTag(ctx, px, py, isIsolated ? `${tr.code} · ${tr.progressPct}%` : tr.code, tr.cls, style);
  }
}

/** Paints the code tag above a dot in its class colour using `style`'s tag font and inks. */
function paintTag(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  tagText: string,
  cls: string,
  style: MapStyle,
) {
  const g = glowOf(cls, style);
  const glow = `rgb(${g[0]},${g[1]},${g[2]})`;
  ctx.font = "bold 10px " + style.font.tag;
  const tagW = ctx.measureText(tagText).width + 8;
  const tagH = 16;
  const tagX = px - tagW / 2;
  const tagY = py - 18;
  ctx.fillStyle = style.ink.tagPlate.css;
  ctx.beginPath();
  ctx.roundRect(tagX, tagY, tagW, tagH, 3);
  ctx.fill();
  ctx.strokeStyle = glow;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = style.ink.tagText.css;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  fillText(ctx, style.fx, tagText, px, tagY + tagH / 2, 10);
}

/** National mode: draws the code tag on the hovered / selected / isolated train's dot
    (the last frame's dots, `natPick`) using `style`; the isolated one also shows its progress. */
function drawNationalTags(M: MapCtx, ctx: CanvasRenderingContext2D, style: MapStyle) {
  const { S, P } = M;
  const st = S.current;
  const f = st.natPick;
  const atlas = P.current.atlas;
  if (!f || !atlas) return;
  const iso = P.current.isolatedTrainCode;
  const hov = st.hover && st.hover.kind === "train" ? st.hover.train.code : null;
  const sel = P.current.selectedTrainCode;
  if (!iso && !hov && !sel) return;
  const tt = atlas.data.train_table;
  for (let i = 0; i < f.count; i++) {
    const q = f.qOf[i];
    const row = tt[f.tl.tIdx[q]];
    if (!row || !(row.code === iso || row.code === hov || row.code === sel)) continue;
    const px = M.X(f.buf[i * 6]);
    const py = M.Y(f.buf[i * 6 + 1]);
    if (px < -20 || px > st.W + 20 || py < -20 || py > st.H + 20) continue;
    // The dot's distance along the run, for the isolated train's progress.
    const total = f.tl.total[q];
    let pct = "";
    if (row.code === iso && total > 0) {
      let j = i;
      while (j > 0 && f.qOf[j - 1] === q) j--;
      const m = natState(f.tl, q, f.m + 1440 * (Math.ceil((f.tl.start[q] - f.m) / 1440) + (i - j)), scratch);
      pct = ` · ${Math.round((m.dist / total) * 100)}%`;
    }
    paintTag(ctx, px, py, row.code + pct, row.class, style);
  }
}
