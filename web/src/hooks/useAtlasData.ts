import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { DecodedAtlas } from "../types";
import { INITIAL_ATLAS_STATE, createAtlasLoader } from "../atlasLoader";
import { initialDirection, initialNational } from "./useUrlState";
import { pickStarter, starterList } from "../starter";
import { pageSession } from "../session";

/* The staged data loader (../atlasLoader.ts) as React state: the loader is
   built once per session and pushes each new state through setState. */
export function useAtlasData({
  atlasRef,
  selectedTrainCode,
  onReady,
  national = false,
}: {
  atlasRef: RefObject<DecodedAtlas | null>;
  /** The open schedule modal asks for the schedules asset. */
  selectedTrainCode: string | null;
  /** National mode is on; leaving it releases the out tables a national
      visit held back (StartOptions.national). */
  national?: boolean;
  /** The atlas is built; `defaultIdx` is the origin to start on. */
  onReady: (defaultIdx: number) => void;
}) {
  const [state, setState] = useState(INITIAL_ATLAS_STATE);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const loader = useMemo(() => createAtlasLoader({ atlasRef, onChange: setState }), [atlasRef]);

  useEffect(() => {
    if (selectedTrainCode === null) return;
    let live = true;
    loader.ensureSchedules(() => live);
    return () => {
      live = false;
    };
  }, [loader, selectedTrainCode]);

  useEffect(() => {
    if (!national) loader.releaseOutTables();
  }, [loader, national]);

  /* ---------- load (phase 1) ---------- */
  useEffect(() => {
    const persistedIn = initialDirection() === "in";
    const city = () => new URLSearchParams(window.location.search).get("city");
    // The pre-paint script (index.template.html) preloads the same starter.
    const starter = pickStarter(starterList(), {
      city: city(),
      national: initialNational(),
      octi: pageSession().geom === "octi",
      inbound: persistedIn,
    });
    return loader.start({
      persistedIn,
      national: initialNational(),
      cityParam: city,
      onReady: (def) => onReadyRef.current(def),
      starter,
    });
  }, [loader]);

  return {
    ...state,
    // National mode's table is timed by the schedules asset.
    ensureSchedules: loader.ensureSchedules,
    ensureNationalIndex: loader.ensureNationalIndex,
    ensureOutTables: loader.ensureOutTables,
    retryTables: loader.retryTables,
    ensureInMap: loader.ensureInMap,
    ensureNationalFlows: loader.ensureNationalFlows,
    ensureNationalEntries: loader.ensureNationalEntries,
    ensureNationalTrains: loader.ensureNationalTrains,
    retryFull: loader.retryFull,
  };
}
