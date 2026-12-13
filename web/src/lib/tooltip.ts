/* Tooltip HTML builders (pure). */
import type { AtlasData, CityPointVM, DecodedAtlas, Direction, DistUnit, Hit, OriginVM } from "../types";
import { esc, fmtSpeed, sourceRows, stationRows } from "./format";
import { asDest, asSrc } from "./cityPoint";
import { rampColor } from "./palette";
import { stationLabel } from "./geo";
import type { MapStyle } from "./skin";

interface TooltipInput {
  data: AtlasData;
  cur: OriginVM;
  direction: Direction;
  distUnit: DistUnit;
  panelDest: CityPointVM | null;
  /** The resolved map style (skin × mode). */
  style: MapStyle;
  /** The hovered section is the Qiongzhou Strait ferry corridor. */
  ferry: boolean;
  /** The hovered section's OSM line names `[name, name:en]`. */
  lines?: [string, string][] | undefined;
  /** The hovered section's posted speed limit, km/h. */
  speed?: number | undefined;
}

/** Flow section `s`'s OSM line names and posted speed limit (undefined when
    untagged): national flows and the outbound view index `sections` / `sec`,
    the inbound view `in_sections` / `inSec`. */
export function sectionInfo(
  atlas: Pick<DecodedAtlas, "data" | "sec" | "inSec">,
  view: { national?: boolean | undefined; direction: Direction },
  s: number,
): { lines: [string, string][]; speed?: number | undefined } {
  const out = view.national || view.direction === "out";
  const sec = (out ? atlas.data.sections : atlas.data.in_sections)[s];
  const names = atlas.data.lines ?? [];
  return {
    lines: (sec?.l ?? []).map((i) => names[i]).filter((n) => n !== undefined),
    speed: (out ? atlas.sec : atlas.inSec).speed[s] || undefined,
  };
}

/** The section card (Signal · Section tooltip): the count, the OSM line
    names (and the ferry crossing), then the signed speed limit. */
function sectionCardHtml(hit: Extract<Hit, { kind: "seg" }>, t: TooltipInput): string {
  const sub = hit.subN !== undefined && hit.subN > 0 && t.panelDest;
  const n = sub ? hit.subN! : hit.n;
  const what =
    (n === 1 ? "train" : "trains") +
    (sub ? (t.direction === "out" ? " to " : " from ") + esc(t.panelDest!.en) : " per day");
  const kicker = sub ? "of " + hit.n + " on this section" : "on this section";
  let html =
    "<div class='sc-head'><div class='sc-n'>" +
    n +
    "</div>" +
    "<div class='sc-what'><div class='sc-label'>" +
    what +
    "</div>" +
    "<div class='tc-kicker'>" +
    kicker +
    "</div></div>" +
    "<div class='sc-swatch'></div></div>";
  const lines = (t.lines ?? []).map(
    ([zh, en]) =>
      "<div class='sc-line'><div class='sc-zh'>" +
      esc(zh) +
      "</div>" +
      (en ? "<div class='sc-en'>" + esc(en) + "</div>" : "") +
      "</div>",
  );
  if (t.ferry) {
    lines.push(
      "<div class='sc-line sc-ferry'><div class='sc-zh'>粤海铁路轮渡</div>" +
        "<div class='sc-en'>Guangdong–Hainan Train Ferry &middot; Qiongzhou Strait crossing</div></div>",
    );
  }
  if (lines.length) html += "<div class='sc-body'>" + lines.join("") + "</div>";
  if (t.speed) {
    const [v, unit] = fmtSpeed(t.speed, t.distUnit).split(" ");
    html +=
      "<div class='sc-foot'><span class='tc-kicker'>Line speed limit</span>" +
      "<span class='sc-speed'><b>" +
      v +
      "</b> " +
      unit +
      "</span></div>";
  }
  return html;
}

const PIN =
  "<svg class='cc-pin' viewBox='0 0 16 16' aria-hidden='true'>" +
  "<circle cx='8' cy='8' r='6' fill='none' stroke='currentColor' stroke-width='1.8'/>" +
  "<circle cx='8' cy='8' r='2' fill='currentColor'/></svg>";

/** The city cards' header: the pin, then the Chinese and English names. */
function cityTitleHtml(c: { zh: string; en: string }): string {
  return "<div class='cc-title'>" + PIN + "<span>" + esc(c.zh) + " " + esc(c.en) + "</span></div>";
}

/** The city card: the pinned city title, the direct-train count, then
    stationRows / sourceRows (the pinned panel's rows) in three groups: train
    mix, journey times (the fastest with its time-band swatch, the colour of
    the city's dot) and distances. */
function cityCardHtml(c: CityPointVM, t: TooltipInput): string {
  const out = t.direction === "out";
  const rows = out ? stationRows(asDest(c), t.cur.en, t.distUnit) : sourceRows(asSrc(c), t.cur.en, t.distUnit);
  const row = ([k, v]: [string, string], swatch = "", accent = false) =>
    "<div class='cc-row'><span>" +
    esc(k) +
    "</span><b" +
    (accent ? " class='cc-accent'" : "") +
    ">" +
    swatch +
    esc(v) +
    "</b></div>";
  const fastest = c.fastest;
  const swatch =
    fastest > 0 ? "<i class='cc-swatch' style='background:" + rampColor(fastest, t.style.pal) + "'></i>" : "";
  return (
    cityTitleHtml(c) +
    "<div class='sc-head'><div class='sc-n'>" +
    rows[0][1] +
    "</div>" +
    "<div class='sc-what'><div class='sc-label'>direct trains / day</div>" +
    "<div class='tc-kicker'>" +
    (out ? "from " : "to ") +
    esc(t.cur.en) +
    "</div></div>" +
    "<div class='sc-swatch'></div></div>" +
    "<div class='cc-rows'>" +
    row(rows[1]) +
    row(rows[2]) +
    "</div>" +
    "<div class='cc-rows'>" +
    row(rows[3], swatch, true) +
    row(rows[4]) +
    "</div>" +
    "<div class='cc-rows sc-foot'>" +
    row(rows[5]) +
    row(rows[6]) +
    "</div>"
  );
}

/** The national city card (Signal · City totals): the city card's pinned
    title over the day's departures and arrivals on a paper strip. */
function natCityCardHtml(c: { zh: string; en: string }, dep: number, arr: number): string {
  const cell = (n: number, label: string) =>
    "<div class='nc-cell'><div class='sc-n'>" +
    n.toLocaleString("en-US") +
    "</div>" +
    "<div class='tc-kicker'>" +
    label +
    "</div></div>";
  return (
    cityTitleHtml(c) +
    "<div class='nc-totals'>" +
    cell(dep, dep === 1 ? "departure" : "departures") +
    cell(arr, arr === 1 ? "arrival" : "arrivals") +
    "</div>"
  );
}

export function tooltipHtml(hit: Hit, t: TooltipInput): string {
  const cur = t.cur;
  const data = t.data;
  let html = "";
  if (hit.kind === "origin") {
    html =
      "<div class='t-title'>" +
      esc(cur.o.zh) +
      " &middot; " +
      esc(cur.en) +
      "</div>" +
      (t.direction === "out"
        ? "<div>The origin &mdash; " +
          cur.o.outbound +
          " trains a day leave " +
          esc(cur.en) +
          " for " +
          cur.dests.length +
          " cities, no change of train.</div>"
        : "<div>The destination &mdash; " +
          cur.o.inbound +
          " trains a day arrive in " +
          esc(cur.en) +
          " from " +
          cur.srcs.length +
          " cities, no change of train.</div>");
  } else if (hit.kind === "station") {
    const c = hit.station;
    if (t.panelDest && t.panelDest.idx === c.idx) {
      const isOrigin = data.origins.some((o) => o.zh === c.zh);
      html =
        "<div class='t-title'>" +
        esc(c.zh) +
        " &middot; " +
        esc(c.en) +
        "</div><div class='t-sub'>" +
        (isOrigin ? "Click again to set as origin city" : "Click again to clear selection") +
        "</div>";
    } else {
      html = cityCardHtml(c, t);
    }
  } else if (hit.kind === "chord") {
    const ch = hit.chord;
    html =
      "<div class='t-title'>" +
      esc(stationLabel(data, ch.a)) +
      " &rarr; " +
      esc(stationLabel(data, ch.b)) +
      "</div>" +
      "<table>" +
      "<tr><td>Trains / day</td><td>" +
      ch.n +
      "</td></tr>" +
      "</table>" +
      "<div class='t-sub'>No track routing &mdash; drawn straight</div>";
  } else if (hit.kind === "seg") {
    html = sectionCardHtml(hit, t);
  } else if (hit.kind === "natCity") {
    html = natCityCardHtml(data.city_table[hit.idx], hit.dep, hit.arr);
  } else if (hit.kind === "train") {
    const tr = hit.train;
    const ink = t.style.ink;
    const isHighSpeed = tr.cls === "G" || tr.cls === "D" || tr.cls === "C";
    const badgeColor = isHighSpeed ? ink.badgeHs.css : ink.badgeConv.css;
    const fromDisplay =
      tr.fromStationEn && tr.fromStationEn !== tr.fromStation
        ? `${esc(tr.fromStation)} <span style='font-size:11px;font-weight:400;opacity:0.8;'>(${esc(tr.fromStationEn)})</span>`
        : esc(tr.fromStation || "");
    const toDisplay =
      tr.toStationEn && tr.toStationEn !== tr.toStation
        ? `${esc(tr.toStation)} <span style='font-size:11px;font-weight:400;opacity:0.8;'>(${esc(tr.toStationEn)})</span>`
        : esc(tr.toStation || "");
    const dwellName =
      tr.dwellStationEn && tr.dwellStationEn !== tr.dwellStation
        ? `${esc(tr.dwellStation || "")} (${esc(tr.dwellStationEn)})`
        : esc(tr.dwellStation || "");

    html =
      "<div class='t-title' style='display:flex;align-items:center;gap:6px;margin-bottom:6px;'>" +
      `<span style='background:${badgeColor};color:${ink.badgeText.css};padding:2px 7px;border-radius:4px;font-size:12px;font-weight:700;font-family:monospace;'>${esc(tr.code)}</span>` +
      `<span style='font-size:13px;font-weight:600;'>${fromDisplay} &rarr; ${toDisplay}</span>` +
      "</div>" +
      (tr.isDwelling
        ? tr.dwellStatus === "origin"
          ? `<div style='font-size:12px;color:${ink.statusDwell.css};font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:4px;'><span>🛑</span> Boarding at ${dwellName} &middot; ${esc(tr.dwellDetail || "")}</div>`
          : tr.dwellStatus === "dest"
            ? `<div style='font-size:12px;color:${ink.statusArrived.css};font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:4px;'><span>🏁</span> Arrived at ${dwellName} &middot; Final Stop</div>`
            : `<div style='font-size:12px;color:${ink.statusDwell.css};font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:4px;'><span>🛑</span> Boarding at ${dwellName}${tr.dwellDetail ? ` &middot; ${esc(tr.dwellDetail)}` : ""}</div>`
        : "") +
      (tr.onChord
        ? `<div style='font-size:12px;color:${ink.statusMuted.css};margin-bottom:6px;'>No track geometry on this leg (straight-line stand-in)</div>`
        : "") +
      "<table style='width:100%;margin-bottom:4px;'>" +
      `<tr><td>Departure</td><td style='text-align:right'><b>${esc(tr.depTime)}</b></td></tr>` +
      `<tr><td>Arrival</td><td style='text-align:right'><b>${esc(tr.arrTime)}</b></td></tr>` +
      `<tr><td>Duration</td><td style='text-align:right'>${Math.floor(tr.durMins / 60)}h ${tr.durMins % 60}m</td></tr>` +
      `<tr><td>Journey Progress</td><td style='text-align:right'><b>${tr.progressPct}%</b></td></tr>` +
      (tr.legKmh
        ? `<tr><td>Speed (leg avg)</td><td style='text-align:right'>~${fmtSpeed(tr.legKmh, t.distUnit)}</td></tr>`
        : "") +
      (tr.trackKmh
        ? `<tr><td>Track limit</td><td style='text-align:right'>${fmtSpeed(tr.trackKmh, t.distUnit)}</td></tr>`
        : "") +
      "</table>" +
      `<div class='t-sub' style='margin-top:6px;color:${badgeColor};font-weight:600;'>Click train to inspect full station schedule</div>`;
  }
  return html;
}
