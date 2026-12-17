import { useEffect, useMemo, useRef, useState } from "react";
import type { DecodedAtlas, Direction, DistUnit, OriginVM } from "./types";
import { buildOrigin, legendTitle, stationName } from "./lib";
import type { NatFilter } from "./lib";
import { useAtlasData } from "./hooks/useAtlasData";
import { initialNational, usePrefs, useUrlSync, writeNationalParam } from "./hooks/useUrlState";
import {
  clearOriginSelection,
  useDeferredOriginRun,
  useFilters,
  useCityPanel,
  useOriginDeferral,
  useTrainSelection,
} from "./hooks/useSelection";
import { useAnimationClock } from "./hooks/useAnimationClock";
import { useNationalMode, useNationalView } from "./hooks/useNationalMode";
import MapHost, { type MapApi } from "./components/MapHost";
import Legend, { type LegendHandle } from "./components/Legend";
import DestinationPanel from "./components/DestinationPanel";
import DeparturesTable from "./components/DeparturesTable";
import Footnote from "./components/Footnote";
import { TimelineScrubber } from "./components/TimelineScrubber";
import TrainScheduleModal from "./components/TrainScheduleModal";
import AppHeader from "./components/AppHeader";
import Toolbar from "./components/Toolbar";
import ActiveFilterBar from "./components/ActiveFilterBar";
import { MapCardSlot, cardBand } from "./components/MapCards";
import { IsolationChip, TimelineExpandButton } from "./components/MapOverlays";
import { LoadingIcon } from "./components/LoadingIcon";
import { mapWaitNote, timelineWaiting, trainsLoadError } from "./lib/loading";
import type { CityPointVM } from "./types";
import { useNationalTable } from "./hooks/useNationalTable";
import { track, tracked } from "./lib/analytics";

/** How many of these filters have something picked. */
const countSet = (...filters: (readonly unknown[] | null | undefined)[]) =>
  filters.filter((f) => f && f.length > 0).length;

export default function App() {
  const atlasRef = useRef<DecodedAtlas | null>(null);
  const mapRef = useRef<MapApi | null>(null);
  const legendRef = useRef<LegendHandle | null>(null);
  const [originIdx, setOriginIdx] = useState(-1);
  const [showOutline, setShowOutline] = useState(true);
  const [showNetwork, setShowNetwork] = useState(true);
  const [showLabels, setShowLabels] = useState(false);
  const [showTimeline] = useState<boolean>(true);
  // National mode (D11 / D13): every national train on one 24h clock, map-only.
  const [national, setNational] = useState<boolean>(initialNational);

  const prefs = usePrefs();
  const { showInfra, distUnit, direction, dark, setDark, style, modeToggle, geom, geomToggle, toggleInfra } = prefs;
  const { selectedTrainCode, setSelectedTrainCode, isolatedTrainCode, setIsolatedTrainCode } = useTrainSelection();
  // Each click on a train opens a fresh timetable (expanded), even the same
  // train or one picked while another's card was minimised: the key remounts it.
  const [trainOpenSeq, setTrainOpenSeq] = useState(0);
  const mode = national ? "national" : "origin";
  const toggleIsolate = (c: string) => {
    if (c !== isolatedTrainCode) track("train_isolate", { mode });
    setIsolatedTrainCode((prev) => (prev === c ? null : c));
  };
  const openTrain = (code: string | null) => {
    setSelectedTrainCode(code);
    if (code) {
      setTrainOpenSeq((n) => n + 1);
      track("train_open", { mode, train_class: code[0] });
    }
  };

  // Behind a starter map an origin switch waits for the full data.
  const deferral = useOriginDeferral();
  const { initialCamera, syncUrl, handleViewChange } = useUrlSync({
    atlasRef,
    mapRef,
    originIdx,
    onCityFromUrl: (idx) => {
      if (deferral.defer(idx)) return;
      setPanelCity(null);
      setOriginIdx(idx);
    },
  });

  const {
    atlas,
    outline,
    network,
    loadError,
    outTablesReady,
    inTablesReady,
    outTablesFailed,
    inTablesFailed,
    lengthsReady,
    lengthsFailed,
    retryTables,
    dataRev,
    inMapLoading,
    schedulesData,
    ensureOutTables,
    ensureInMap,
    nationalTrains,
    nationalTrainsFailed,
    ensureNationalTrains,
    nationalFlows,
    nationalEntries,
    nationalFlowsFailed,
    nationalIndex,
    nationalIndexFailed,
    ensureNationalIndex,
    ensureSchedules,
    ensureNationalFlows,
    ensureNationalEntries,
    fullPending,
    fullFailed,
    retryFull,
  } = useAtlasData({
    atlasRef,
    selectedTrainCode,
    national,
    onReady: (def) => {
      setOriginIdx(def);
      syncUrl(def, initialCamera);
    },
  });

  // The staged files merge into the origins in place (same objects), so the
  // atlas plus dataRev (bumped on each merge) is the version buildOrigin reads.
  const merged = useMemo(() => (atlas ? { atlas, rev: dataRev } : null), [atlas, dataRev]);
  const cur: OriginVM | null = useMemo(
    () => (merged && originIdx >= 0 ? buildOrigin(merged.atlas, originIdx) : null),
    [merged, originIdx],
  );

  const filters = useFilters(cur, distUnit);
  const { viewCur, dispatch: dispatchFilters } = filters;
  const { classes: selectedClasses, trainCodes: selectedTrainCodes } = filters.filters;
  // National mode's filters: class plus the index-answered ones.
  const { hours, distBins, durBins } = filters;
  const natFilter: NatFilter = useMemo(
    () => ({ classes: selectedClasses, hours, distBins, durBins, trainCodes: selectedTrainCodes, unit: distUnit }),
    [selectedClasses, hours, distBins, durBins, selectedTrainCodes, distUnit],
  );

  const natData = useNationalTable(national, atlas, schedulesData, nationalIndex, natFilter);

  const selectedTrainVM = useMemo(() => {
    if (!selectedTrainCode || !cur || national) return null;
    const list = direction === "out" ? cur.deps : cur.arrs;
    return list.find((t) => t.code === selectedTrainCode) || null;
  }, [selectedTrainCode, cur, direction, national]);

  // The isolated train's card text (its route and fastest-time band colour).
  const isolatedVM = useMemo(
    () => (isolatedTrainCode && cur ? (cur.deps.find((t) => t.code === isolatedTrainCode) ?? null) : null),
    [isolatedTrainCode, cur],
  );
  const isolatedRoute = isolatedVM
    ? `${stationName(isolatedVM.fsZh, isolatedVM.fsEn, "zh-en")} → ${stationName(isolatedVM.tsZh, isolatedVM.tsEn, "zh-en")}`
    : "";
  const isolatedBand = cardBand(isolatedVM ? isolatedVM.dur : 0, style);

  const { panelCity, setPanelCity, availableClasses, closePanel } = useCityPanel({
    cur,
    viewCur,
    direction,
    outTablesReady,
    inTablesReady,
    dispatchFilters,
    mapRef,
    national,
  });

  const { isTimelineCollapsed, expandTimeline, collapseTimeline, playFrom } = useAnimationClock(
    mapRef,
    direction,
    national,
  );
  const {
    natFlowsOn,
    toggleNatFlows,
    natLayersDrawn,
    natCity,
    setNatCity,
    natCityRow,
    nationalTrainT,
    natLoadError,
    retryNatLoad,
  } = useNationalMode({
    national,
    atlas,
    selectedTrainCode,
    isolatedTrainCode,
    isTimelineCollapsed,
    nationalFlowsFailed,
    nationalTrainsFailed,
    nationalIndexFailed,
    ensureNationalTrains,
    ensureNationalFlows,
    ensureNationalEntries,
    ensureNationalIndex,
    ensureSchedules,
  });
  const { natStats, natPoint, natRows, natSub } = useNationalView({
    national,
    atlas,
    nationalFlows,
    nationalIndex,
    natFilter,
    natSel: natData?.sel ?? null,
    natCity,
    natCityRow,
  });
  // The isolated train belongs to the outbound animation.
  useEffect(() => {
    if (direction === "in" && !national) setIsolatedTrainCode(null);
  }, [direction, national, setIsolatedTrainCode]);

  // A new origin starts clean: the selected / isolated train and the selected
  // destination belonged to the previous one (filters reset in selectOrigin).
  useEffect(() => {
    clearOriginSelection({ setSelectedTrainCode, setIsolatedTrainCode, setPanelCity });
  }, [originIdx, setSelectedTrainCode, setIsolatedTrainCode, setPanelCity]);

  // National mode closes the city panel.
  useEffect(() => {
    if (!national) return;
    setPanelCity(null);
  }, [national, setPanelCity]);
  const setNationalMode = (v: boolean) => {
    if (v === national) return;
    // A selected or isolated train belongs to the mode it was picked in.
    setSelectedTrainCode(null);
    setIsolatedTrainCode(null);
    setNational(v);
    writeNationalParam(v);
    track("mode_switch", { mode: v ? "national" : "origin" });
  };

  /* ---------- actions ---------- */
  const selectOrigin = (idx: number) => {
    if (deferral.defer(idx)) return;
    setPanelCity(null);
    dispatchFilters({ type: "clearAll" });
    setOriginIdx(idx);
    syncUrl(idx);
    const o = atlas?.data.origins[idx];
    if (o) track("origin_select", { city: o.en || o.zh });
  };

  useDeferredOriginRun(deferral, fullPending, originIdx, selectOrigin);

  // Debug / test handles on window (web/tools drive the app through them). Set
  // once; each handle reads the latest render's values through a ref.
  const debugRef = useRef({ atlas, selectOrigin, setDark });
  debugRef.current = { atlas, selectOrigin, setDark };
  useEffect(() => {
    window.__mapApi = mapRef.current;
    window.__selectOrigin = (zh: string) => {
      const origins = debugRef.current.atlas?.data.origins || [];
      const idx = origins.findIndex((o) => o.zh === zh);
      if (idx >= 0) debugRef.current.selectOrigin(idx);
    };
    window.__setShowOutline = setShowOutline;
    window.__setDark = (d: boolean) => debugRef.current.setDark(d);
  }, []);

  const handleSelectDest = (d: CityPointVM | null) => {
    if (d === null) {
      setPanelCity(null);
      return;
    }
    if (panelCity && panelCity.idx === d.idx) {
      const origins = atlas?.data.origins || [];
      const nextIdx = origins.findIndex((o) => o.zh === d.zh);
      // Behind a starter map the other origins have not loaded: the pin stays.
      if (fullPending) return;
      if (nextIdx >= 0) {
        selectOrigin(nextIdx);
        dispatchFilters({ type: "setClasses", classes: [] });
        mapRef.current?.fitCountry();
      } else {
        setPanelCity(null);
      }
    } else {
      setPanelCity(d);
    }
  };

  // Switching direction keeps the selected city and re-renders from
  // the other direction's fields; the pinned city and the table's
  // filter/sort state reset (the table remounts on the direction key).
  // The first flip to a direction stages its files: map first (paint),
  // then its tables behind it; flipping back just ensures that
  // direction's tables are on their way.
  const setDirection = (d: Direction) => {
    if (d === direction) return;
    if (d === "in") {
      ensureInMap();
    } else {
      ensureOutTables();
    }
    setPanelCity(null);
    dispatchFilters({ type: "clearAll" });
    prefs.setDirection(d);
    track("direction_switch", { direction: d });
  };

  const setDistUnit = (u: DistUnit) => {
    if (u === distUnit) return;
    prefs.setDistUnit(u);
    // A selected distance bar was sized in the old unit; drop it rather than keep a stale range.
    dispatchFilters({ type: "unitChanged" });
    // The open panel re-renders from state; refresh a visible tooltip too.
    if (mapRef.current) mapRef.current.refreshTooltip();
  };

  const timelineOpen = (direction === "out" || national) && showTimeline && !isTimelineCollapsed;
  // What the map and the animation bar were asked for and still wait on (lib/loading).
  const wait = {
    national,
    direction,
    timelineOpen,
    isolated: isolatedTrainCode !== null,
    outTablesReady,
    lengthsReady,
    outTablesFailed,
    lengthsFailed,
    natFlowsOn,
    nationalFlowsLoaded: nationalFlows !== null,
    nationalFlowsFailed,
    nationalTrainsLoaded: nationalTrains !== null,
    nationalTrainsFailed,
    fullPending,
  };
  const mapWait = mapWaitNote(wait);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  // Opening the panel scrolls the page just far enough that its bottom edge
  // meets the viewport bottom (instantly under reduced motion); closing it
  // leaves the scroll position alone.
  const wasOpen = useRef(timelineOpen);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = timelineOpen;
    if (!timelineOpen || was) return;
    const el = timelineRef.current;
    if (!el) return;
    const dy = el.getBoundingClientRect().bottom - window.innerHeight;
    if (dy <= 0) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollBy({ top: dy, behavior: still ? "auto" : "smooth" });
  }, [timelineOpen]);

  const origins = atlas ? atlas.data.origins : [];

  return (
    <>
      <div className="stage">
        <AppHeader
          cur={national ? null : cur}
          viewCur={national ? null : viewCur}
          direction={direction}
          distUnit={distUnit}
          selectedClasses={selectedClasses}
          hasHistFilter={filters.hasHistFilter}
          selectedTrainCodes={selectedTrainCodes}
          outTablesReady={outTablesReady}
          inTablesReady={inTablesReady}
          trainCount={national && natStats ? natStats.trains : atlas ? atlas.data.train_table.length : 0}
          isNational={national}
          onSetNational={setNationalMode}
          national={national ? { cities: natStats?.cities ?? null, maxFlow: natStats?.maxFlow ?? null } : null}
        />

        <Toolbar
          origins={origins}
          originsWaiting={fullPending}
          originIdx={originIdx}
          onSelectOrigin={selectOrigin}
          direction={direction}
          onSetDirection={setDirection}
          selectedClasses={selectedClasses}
          onClearClasses={() => dispatchFilters({ type: "setClasses", classes: [] })}
          onToggleClass={(cls) => {
            if (!selectedClasses.includes(cls)) track("class_filter", { train_class: cls });
            dispatchFilters({ type: "toggleClass", cls });
          }}
          availableClasses={availableClasses}
          panelCity={panelCity}
          cur={cur}
          mapRef={mapRef}
          showNetwork={showNetwork}
          onToggleNetwork={tracked("ui_toggle", { control: "network" }, () => setShowNetwork((v) => !v))}
          showLabels={showLabels}
          onToggleLabels={tracked("ui_toggle", { control: "labels" }, () => setShowLabels((v) => !v))}
          showInfra={showInfra}
          onToggleInfra={tracked("ui_toggle", { control: "infra" }, toggleInfra)}
          distUnit={distUnit}
          onSetDistUnit={setDistUnit}
          dark={dark}
          modeToggle={modeToggle}
          geom={geom}
          geomToggle={geomToggle}
          onSetDark={setDark}
          national={national}
          showFlows={natFlowsOn}
          onToggleFlows={tracked("ui_toggle", { control: "national_flows" }, toggleNatFlows)}
          activeFilterCount={selectedClasses.length + countSet(hours, distBins, durBins, selectedTrainCodes)}
        />

        <MapHost
          ref={mapRef}
          atlas={atlas}
          outline={outline}
          network={network}
          showOutline={showOutline}
          baseCur={cur}
          cur={viewCur}
          direction={direction}
          style={style}
          showNetwork={showNetwork}
          showLabels={showLabels}
          showInfra={showInfra}
          distUnit={distUnit}
          panelDest={panelCity}
          loadError={loadError ?? natLoadError ?? trainsLoadError(wait)}
          onRetry={loadError ? undefined : natLoadError ? retryNatLoad : retryTables}
          inLoading={direction === "in" && inMapLoading && !national}
          national={national}
          nationalTrains={nationalTrains}
          nationalLayers={natLayersDrawn}
          nationalFlows={nationalFlows}
          nationalEntries={nationalEntries}
          nationalFilter={natFilter}
          nationalIndex={nationalIndex}
          onSelectDest={handleSelectDest}
          selectedTrainCode={selectedTrainCode}
          onSelectTrain={openTrain}
          isolatedTrainCode={isolatedTrainCode}
          onSelectIsolatedTrain={setIsolatedTrainCode}
          onSelectNatCity={setNatCity}
          legendRef={legendRef}
          initialCamera={initialCamera}
          onViewChange={handleViewChange}
        >
          <MapCardSlot />
          {fullFailed ? (
            <div className="map-loading is-error" role="alert">
              The other cities could not be loaded.{" "}
              <button type="button" className="mc-btn" onClick={retryFull}>
                Retry
              </button>
            </div>
          ) : (
            mapWait && (
              <div className="map-loading" role="status">
                <LoadingIcon />
                {mapWait}
              </div>
            )
          )}
          {(direction === "out" || national) && isolatedTrainCode && isolatedTrainCode !== selectedTrainCode && (
            <IsolationChip
              code={isolatedTrainCode}
              route={isolatedRoute}
              band={isolatedBand}
              onTimetable={() => openTrain(isolatedTrainCode)}
              onExit={() => setIsolatedTrainCode(null)}
            />
          )}
          <ActiveFilterBar
            classes={selectedClasses}
            hours={hours}
            distBins={distBins}
            durBins={durBins}
            trainCodes={selectedTrainCodes}
            onClearClass={(cls) => dispatchFilters({ type: "removeClass", cls })}
            onClearHours={() => dispatchFilters({ type: "setHours", hours: [] })}
            onClearDist={() => dispatchFilters({ type: "setDistBins", bins: [] })}
            onClearDur={() => dispatchFilters({ type: "setDurBins", bins: [] })}
            onClearTrains={() => dispatchFilters({ type: "setTrainCodes", codes: [] })}
            onClearAll={() => dispatchFilters({ type: "clearAll" })}
          />
          <DestinationPanel
            point={national ? natPoint : panelCity}
            rows={national ? natRows : undefined}
            sub={national ? natSub : undefined}
            link={(() => {
              if (!national || !natCityRow || !atlas) return null;
              const oi = atlas.data.origins.findIndex((o) => o.zh === natCityRow.zh);
              if (oi < 0) return null;
              return {
                label: "See all departures →",
                onClick: () => {
                  setNatCity(null);
                  setNationalMode(false);
                  selectOrigin(oi);
                },
              };
            })()}
            direction={national ? "out" : direction}
            cityEn={!national && cur ? cur.en : ""}
            cityZh={!national && cur ? cur.o.zh : ""}
            unit={distUnit}
            onClose={national ? () => setNatCity(null) : closePanel}
          />
          <div id="legendCol">
            <Legend
              ref={legendRef}
              national={national}
              style={style}
              title={legendTitle(style, { national, direction, cityEn: cur ? cur.en : null })}
            />
          </div>

          {(direction === "out" || national) && isTimelineCollapsed && (
            <TimelineExpandButton onExpand={expandTimeline} />
          )}
        </MapHost>
      </div>

      {/* The animation panel sits in the page flow under the map (outside
          the stage, so the map keeps its height), above the section below. */}
      {timelineOpen && (
        <div ref={timelineRef}>
          <TimelineScrubber
            mapRef={mapRef}
            style={style}
            direction={direction}
            waiting={timelineWaiting(wait)}
            originZh={cur?.o.zh}
            onCollapse={collapseTimeline}
          />
        </div>
      )}

      <DeparturesTable
        key={national ? "national" : direction}
        cur={national ? null : cur}
        national={natData}
        unit={distUnit}
        direction={direction}
        panelCity={panelCity}
        filters={filters.filters}
        dispatch={dispatchFilters}
        outTablesReady={outTablesReady}
        inTablesReady={inTablesReady}
        tablesFailed={direction === "out" ? outTablesFailed : inTablesFailed}
        onRetryTables={retryTables}
        atlas={atlas}
        onSelectOrigin={selectOrigin}
        onClearFilter={() => {
          closePanel();
          dispatchFilters({ type: "setTrainCodes", codes: [] });
        }}
        onSelectTrain={openTrain}
        onToggleIsolate={toggleIsolate}
        isolatedTrainCode={isolatedTrainCode}
        onClearTrainIsolation={() => setIsolatedTrainCode(null)}
        onSelectCity={(c) => handleSelectDest(c)}
      />

      <footer id="pageFooter">{atlas ? atlas.data.about : ""}</footer>

      <Footnote national={national} />

      <TrainScheduleModal
        key={trainOpenSeq}
        code={selectedTrainCode}
        timelineOpen={timelineOpen}
        trainT={selectedTrainVM ? selectedTrainVM.t : nationalTrainT}
        trainRow={(() => {
          const t = selectedTrainVM ? selectedTrainVM.t : nationalTrainT;
          return t !== null && atlas ? atlas.data.train_table[t] : null;
        })()}
        calendar={atlas?.data.calendar}
        onClose={() => setSelectedTrainCode(null)}
        schedulesData={schedulesData}
        stationTable={atlas ? atlas.data.station_table : []}
        style={style}
        unit={distUnit}
        trainVM={selectedTrainVM}
        national={national}
        isIsolated={isolatedTrainCode === selectedTrainCode}
        onToggleIsolate={toggleIsolate}
        onPlayFrom={(mins) => playFrom(national ? ((mins % 1440) + 1440) % 1440 : mins)}
        onJumpToTime={(mins) => {
          // The national clock is one day.
          mapRef.current?.setTime(national ? ((mins % 1440) + 1440) % 1440 : mins);
        }}
        mapRef={mapRef}
        originCityZh={national ? undefined : cur?.o.zh}
        originCityEn={national ? undefined : cur?.en}
        direction={national ? "out" : direction}
      />
    </>
  );
}
