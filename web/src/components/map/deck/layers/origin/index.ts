/* Origin-view layers (one origin's flows, its trains and its stations), drawn over the
   backdrop. The national view's counterpart is ../national. */
import type { Layer } from "@deck.gl/core";
import { stationT } from "../../../../../lib/camera";
import { dotPlaces } from "../../../../../lib/closeups";
import { getSelCache, isTrainShown, originIsolatedCities, stationStates } from "../../../../../lib/mapModel";
import { closeupOf, stepCloseup } from "../../../closeup";
import type { MapCtx } from "../../../context";
import type { LayerCaches } from "../caches";
import { flowLayers } from "../flows";
import { stationLayers } from "../stations";
import { shownTrains, trainLayers } from "../trains";

/** The origin view's layers over the backdrop: the flows under the trains, the trains
    (animation on), the flows' over layers, then the stations. Nothing without an origin
    or a flow set. Also refreshes `unlitCities` and steps the closeup. */
export function originLayers(M: MapCtx, lc: LayerCaches): Layer[] {
  const { P, S } = M;
  const layers: Layer[] = [];
  const style = P.current.style;
  const set = M.flowsSet();
  const cur = P.current.cur;
  if (!set || !cur) return layers;
  const st = S.current;
  const { under, over } = flowLayers({
    set,
    ms: {
      cur,
      baseCur: P.current.baseCur,
      dir: P.current.direction,
      animTime: st.animTime,
      animEnabled: st.animEnabled,
      showInfra: P.current.showInfra,
      panelDest: P.current.panelDest,
      iso: P.current.isolatedTrainCode,
      style,
    },
    caches: st,
    memo: lc.flows,
    style,
    scale: st.view.scale,
    fitScale: st.fitScale,
    hover: st.hover,
    activeTrainsAt: M.activeTrainsAt,
    chords: cur.chords,
  });
  layers.push(...under);
  if (st.animEnabled) {
    const tl = M.activeTimeline();
    const active = tl ? M.activeTrainsAt(tl, st.animTime) : [];
    const iso = P.current.isolatedTrainCode;
    const shown = shownTrains(active, (code) => isTrainShown(P.current, st, st.animTime, code), iso);
    layers.push(
      ...trainLayers({
        pool: lc.trains,
        trains: shown,
        scale: st.view.scale,
        isolatedCode: iso,
        selectedCode: P.current.selectedTrainCode,
        hoveredCode: st.hover && st.hover.kind === "train" ? st.hover.train.code : null,
        animTime: st.animTime,
        style,
      }),
    );
  }
  layers.push(...over);
  const sk = stationT(st.view, st.fitScale);
  const pd = P.current.panelDest ?? null;
  const hover = st.hover;
  const shown = originIsolatedCities(cur, P.current.direction, P.current.isolatedTrainCode);
  const states = stationStates(
    {
      shown,
      points: M.points(),
      panelDest: pd,
      hoverIdx: hover && hover.kind === "station" ? hover.station.idx : -1,
      style,
      animEnabled: st.animEnabled,
      animTime: st.animTime,
      totalMins: M.activeTimeline()?.totalMins,
      sk,
    },
    getSelCache(P.current, st),
  );
  // Picking and labels skip the cities not yet lit by the animation.
  // (an isolated train also hides every city but its far end)
  const litIdx = new Set(states.filter((s) => s.lit).map((s) => s.idx));
  st.unlitCities =
    st.animEnabled || shown
      ? new Set(
          M.points()
            .filter((c) => !litIdx.has(c.idx))
            .map((c) => c.idx),
        )
      : null;
  stepCloseup(M);
  const closeup = closeupOf(M);
  const originPt: [number, number] = [cur.o.pt[0], cur.o.pt[1]];
  layers.push(
    ...stationLayers({
      states,
      style,
      hasDest: !!pd,
      originPt,
      originPlaces: dotPlaces(originPt, closeup?.byCity.get(cur.o.zh), closeup?.k ?? 0).map((p) => p.pos),
      panelDest: pd,
      hoverStation: hover && hover.kind === "station" ? hover.station : null,
      hoverOrigin: !!hover && hover.kind === "origin",
      sk,
      closeup,
      key: [
        style.key,
        Math.round(sk * 1000),
        st.closeupK,
        st.animEnabled ? st.animTime : -1,
        pd?.idx,
        hover?.kind,
        hover && hover.kind === "station" ? hover.station.idx : -1,
        P.current.cur?.o.zh,
        P.current.direction,
      ].join("|"),
      posKey: (cur.o.zh ?? "") + "|" + P.current.direction,
    }),
  );
  return layers;
}
