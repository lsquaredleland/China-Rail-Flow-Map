import { useEffect, useRef, useState } from "react";
import type { CityPointVM, DestVM, Direction, DistUnit, SrcVM } from "../types";
import { sourceRows, stationRows } from "../lib";
import { CityCard, InSlot } from "./MapCards";

interface Props {
  point: Pick<CityPointVM, "idx" | "zh" | "en" | "trains"> | null;
  /** The table rows. Default: the origin view's rows for `point` (a DestVM
      outbound, a SrcVM inbound); national mode passes its own. */
  rows?: [string, string][] | undefined;
  direction: Direction;
  /** The selected city (origin outbound, destination inbound); none in national mode. */
  cityEn?: string | undefined;
  cityZh?: string | undefined;
  unit: DistUnit;
  /** Minimised card line before the count; national mode has no origin
      ("120 departures · 98 arrivals"). Default: "from <city>". */
  sub?: string | undefined;
  /** Replaces the "See all N trains" link (national: jump to that city's origin view). */
  link?: { label: string; onClick: () => void } | null;
  onClose: () => void;
}

/** The panel's headline (skins that show it; hidden in paper, which keeps
    these numbers as table rows): the day's direct trains as a large
    three-digit count, the fast / conventional split beside it and as a
    tick bar under it. Conventional is the trains that are not fast. */
export function PanelHead({ trains, fast }: { trains: number; fast: number }) {
  const conv = Math.max(0, trains - fast);
  return (
    <div className="dp-term dp-head">
      <div className="dp-head-row">
        <div className="dp-head-n">
          <span className="dp-k">Direct trains / day</span>
          <span className="dp-big">{String(trains).padStart(3, "0")}</span>
        </div>
        <div className="dp-head-split">
          <span>
            <span className="dp-k">Fast G/D/C/S</span> {fast}
          </span>
          <span>
            <span className="dp-k">Conventional</span> {conv}
          </span>
        </div>
      </div>
      <div className="dp-bar" aria-hidden="true">
        <span className="dp-bar-fast" style={{ flexGrow: fast }} />
        <span className="dp-bar-conv" style={{ flexGrow: conv }} />
      </div>
    </div>
  );
}

/** The share of the day's trains that end (outbound) or start (inbound) at
    the city, as a label, "n / of · p %" and a tick bar (skins that show it). */
export function EndBar({ label, n, of }: { label: string; n: number; of: number }) {
  const pct = of > 0 ? (100 * n) / of : 0;
  return (
    <div className="dp-term dp-end">
      <div className="dp-end-row">
        <span className="dp-k">{label}</span>
        <span>
          {n} / {of} · {pct.toFixed(1)} %
        </span>
      </div>
      <div className="dp-bar is-thin" aria-hidden="true">
        <span className="dp-bar-end" style={{ width: pct.toFixed(1) + "%" }} />
      </div>
    </div>
  );
}

/* The pinned city detail card: a corner panel on wide screens, a bottom
   sheet on phones (CSS). Outbound it describes a destination reached
   from the origin; inbound it mirrors for a source city sending trains
   in. Pinning a city also filters the table below the map to that
   city; App owns that coupling. */

/** The leading stationRows / sourceRows rows that PanelHead and EndBar repeat
    (trains, of which fast, ending or starting); a skin showing those may hide
    these rows (class dp-in-head). */
const HEAD_ROWS = 3;
export default function DestinationPanel({
  point,
  rows: givenRows,
  direction,
  cityEn = "",
  cityZh,
  unit,
  sub,
  link,
  onClose,
}: Props) {
  // Minimized keeps the selection (map highlight, flows, table filter);
  // only the card collapses. It stays minimized while another city is
  // picked (the pill just follows), and resets once the panel is closed.
  const [minimized, setMinimized] = useState(false);
  const hasPoint = point !== null;
  const minBtn = useRef<HTMLButtonElement | null>(null);
  const expandBtn = useRef<HTMLButtonElement | null>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (!hasPoint) setMinimized(false);
  }, [hasPoint]);
  // Hand keyboard focus to the control that replaces the one just used.
  useEffect(() => {
    if (!toggled.current) return;
    (minimized ? expandBtn : minBtn).current?.focus({ preventScroll: true });
  }, [minimized]);
  const setMin = (v: boolean) => {
    toggled.current = true;
    setMinimized(v);
  };

  if (!point) return null;
  const rows =
    givenRows ??
    (direction === "out" ? stationRows(point as DestVM, cityEn, unit) : sourceRows(point as SrcVM, cityEn, unit));

  // The headline block and end bar of the skins that show them (styles/skins/terminal;
  // hidden in paper): the origin view's own rows only, from fields the point
  // already carries.
  const head = givenRows
    ? null
    : direction === "out"
      ? { fast: (point as DestVM).fast ?? 0, end: (point as DestVM).terminating ?? 0, endLabel: "Trains ending here" }
      : { fast: (point as SrcVM).fast ?? 0, end: (point as SrcVM).originating ?? 0, endLabel: "Trains starting here" };

  const scrollToDepartures = (e: React.MouseEvent) => {
    e.preventDefault();
    const el = document.getElementById("departures");
    if (el) el.scrollIntoView({ behavior: "smooth" });
  };

  if (minimized) {
    return (
      <CityCard
        en={point.en}
        zh={point.zh}
        sub={sub !== undefined ? sub : `${direction === "out" ? "from " : "to "}${cityEn}`}
        count={point.trains}
        onExpand={() => setMin(false)}
        onClose={onClose}
        expandRef={expandBtn}
      />
    );
  }

  return (
    <InSlot>
      <div id="destPanel">
        <div className="dp-actions">
          <button
            ref={minBtn}
            id="destMin"
            type="button"
            title="Minimize to a compact pill"
            aria-label="Minimize city details"
            onClick={() => setMin(true)}
          >
            —
          </button>
          <button
            id="destClose"
            type="button"
            title="Close city details (Esc)"
            aria-label="Close city details"
            onClick={onClose}
          >
            &times;
          </button>
        </div>
        <div id="destBody">
          <div className="dp-badge">SELECTED</div>
          <div className="dp-title">
            {point.en} &middot; {point.zh}
          </div>
          {cityEn && (
            <div className="dp-sub">
              {direction === "out" ? "from " : "to "}
              {cityEn} &middot; {cityZh}
            </div>
          )}
          {head && <PanelHead trains={point.trains} fast={head.fast} />}
          <table className={head ? "dp-has-head" : undefined}>
            <tbody>
              {rows.map((r, i) => {
                const isAccent = r[0].startsWith("Fastest") || r[0] === "By rail";
                // stationRows / sourceRows lead with trains, fast and ending
                // (starting): the rows the headline and end bar repeat
                const inHead = head !== null && i < HEAD_ROWS;
                return (
                  <tr key={r[0]} className={inHead ? "dp-in-head" : undefined}>
                    <td>{r[0]}</td>
                    <td className={isAccent ? "accent-val" : undefined}>{r[1]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {head && <EndBar label={head.endLabel} n={head.end} of={point.trains} />}
          {link ? (
            <div className="dp-link-row">
              <a
                href="#"
                className="dp-link"
                onClick={(e) => {
                  e.preventDefault();
                  link.onClick();
                }}
              >
                {link.label}
              </a>
            </div>
          ) : (
            point.trains > 0 && (
              <div className="dp-link-row">
                <a href="#departures" className="dp-link" onClick={scrollToDepartures}>
                  See all {point.trains} trains &darr;
                </a>
              </div>
            )
          )}
        </div>
      </div>
    </InSlot>
  );
}
