import type { DecodedAtlas } from "../../types";
import { runDays } from "../../lib";

/** The run days of a train, as one label ("Daily", "Weekends", "Fri–Sun", ...). */
export function RunsLabel({
  days,
  pattern,
  calendar,
}: {
  days?: string | undefined;
  pattern?: string | undefined;
  calendar?: readonly string[] | undefined;
}) {
  const r = runDays(days, pattern, calendar);
  return <span className="runs-label">{r ? r.label : "—"}</span>;
}

/** The "Runs" table cell of an origin-view row, looked up by train_table index. */
export default function RunsCell({ atlas, t }: { atlas?: DecodedAtlas | null | undefined; t: number }) {
  const row = atlas?.data.train_table[t];
  return (
    <td className="c-runs">
      <RunsLabel days={row?.days} pattern={row?.pattern} calendar={atlas?.data.calendar} />
    </td>
  );
}
