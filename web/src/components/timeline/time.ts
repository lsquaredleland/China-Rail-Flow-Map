// The timeline's pure maths: the non-linear slider scale, the clock text and
// the rush badge for a given time. No DOM, no React.

// 75% of slider track visual width is dedicated to Day 1 (0–24h)
// 25% is dedicated to the trans-continental tail (24h–55h+)
const SPLIT_SLIDER = 750; // out of 1000

// Day 1 always takes the first 75%, so the fixed ticks and rush zones line
// up; an origin whose trains all arrive by 24:00 has an empty tail.
export function timeToSlider(tMins: number, totalMins: number): number {
  const tot = Math.max(1440, totalMins);
  if (tMins <= 1440 || tot <= 1440) {
    return Math.max(0, Math.min(SPLIT_SLIDER, (tMins / 1440) * SPLIT_SLIDER));
  }
  const fracTail = Math.max(0, Math.min(1, (tMins - 1440) / (tot - 1440)));
  return SPLIT_SLIDER + fracTail * (1000 - SPLIT_SLIDER);
}

export function sliderToTime(sliderVal: number, totalMins: number): number {
  const tot = Math.max(1440, totalMins);
  const s = Math.max(0, Math.min(1000, sliderVal));
  if (s <= SPLIT_SLIDER || tot <= 1440) {
    return (Math.min(s, SPLIT_SLIDER) / SPLIT_SLIDER) * 1440;
  }
  const fracTail = (s - SPLIT_SLIDER) / (1000 - SPLIT_SLIDER);
  return 1440 + fracTail * (tot - 1440);
}

/** The time `delta` slider steps (of 1000) away from `tMins`, clamped to the track. */
export function stepTime(tMins: number, totalMins: number, delta: number): number {
  const s = Math.max(0, Math.min(1000, timeToSlider(tMins, totalMins) + delta));
  return sliderToTime(s, totalMins);
}

/** A slider value (0..1000) as the CSS percentage the fill and needle use. */
export function sliderPct(sliderVal: number): string {
  return (sliderVal / 10).toFixed(2);
}

/** "HH:MM" for minutes into a day. */
function hhmm(minsInDay: number): string {
  const hh = Math.floor(minsInDay / 60);
  const mm = minsInDay % 60;
  return `${hh < 10 ? "0" : ""}${hh}:${mm < 10 ? "0" : ""}${mm}`;
}

/** The day number (1-based), the minutes into that day and its "HH:MM" clock. */
export function clockOf(t: number): { day: number; minsInDay: number; clock: string } {
  const day = Math.floor(t / 1440) + 1;
  const minsInDay = Math.floor(t % 1440);
  return { day, minsInDay, clock: hhmm(minsInDay) };
}

/** Format minutes from midnight across multiple days (Day 1, Day 2, Day 3). */
export function fmtTimelineClock(mins: number, totalMins: number = 1440): string {
  const m = Math.max(0, Math.floor(mins));
  const day = Math.floor(m / 1440) + 1;
  const clock = hhmm(m % 1440);
  if (totalMins > 1440) {
    return `Day ${day} · ${clock}`;
  }
  if (m >= 1440) return "24:00";
  return clock;
}

type RushInk = "rushDone" | "rushPeak" | "rushNight" | "rushTail" | "rushRegular";

/** The rush badge's text and ink for time `t` of a run `totM` minutes long. */
export function rushBadge(t: number, totM: number, national: boolean): { text: string; ink: RushInk } {
  const { day, minsInDay } = clockOf(t);
  if (t >= totM && !national) return { text: "ALL ARRIVED", ink: "rushDone" };
  if (day === 1 && minsInDay >= 420 && minsInDay <= 570) return { text: "MORNING RUSH", ink: "rushPeak" };
  if (day === 1 && minsInDay >= 1050 && minsInDay <= 1230) return { text: "EVENING RUSH", ink: "rushPeak" };
  if (day === 1 && minsInDay < 360) return { text: "NIGHT SERVICES", ink: "rushNight" };
  if (day > 1) return { text: `DAY ${day} TAIL`, ink: "rushTail" };
  return { text: "DAY 1 REGULAR", ink: "rushRegular" };
}
