// Unit tests for TimelineScrubber:
// labels in origin vs national mode, and Finish present in both.
import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TimelineScrubber } from "../src/components/TimelineScrubber";
import { mapStyle } from "../src/lib";

const noop = () => {};

describe("TimelineScrubber", () => {
  test("collapsed state when onCollapse is not provided", () => {
    const h = renderToStaticMarkup(
      <TimelineScrubber mapRef={{ current: null }} style={mapStyle("paper", "light")} direction="out" />,
    );
    expect(h).toContain("timeline-collapsed-bar");
    expect(h).toContain("24h Flow Animation · Expand ▴");
    expect(h).not.toContain("timeline-bar-dock");
  });

  test("origin outbound mode: DEPARTED, ARRIVED, TOTAL labels, and Finish present", () => {
    const h = renderToStaticMarkup(
      <TimelineScrubber
        mapRef={{ current: null }}
        style={mapStyle("paper", "light")}
        direction="out"
        onCollapse={noop}
      />,
    );
    expect(h).toContain("timeline-bar-dock");
    expect(h).toContain("DEPARTED");
    expect(h).toContain("ARRIVED");
    expect(h).toContain("TOTAL");
    expect(h).not.toContain("RUNNING");
    expect(h).not.toContain("TRAINS");
    expect(h).toContain("Finish");
    expect(h).toContain("tb-speed-select");
    expect(h).toContain('<button type="button" class="tb-tick-item at-0"');
    expect(h).toContain('<button type="button" class="tb-tick-item at-end"');
  });

  test("waiting for its trains: a loading line with its icon, the counters hidden; none once loaded", () => {
    const bar = (waiting: boolean) =>
      renderToStaticMarkup(
        <TimelineScrubber
          mapRef={{ current: null }}
          style={mapStyle("paper", "light")}
          direction="out"
          waiting={waiting}
          onCollapse={noop}
        />,
      );
    const h = bar(true);
    expect(h).toContain('aria-busy="true"');
    expect(h).toContain('<div class="tb-loading" role="status"><span class="ld-icon" aria-hidden="true"></span>');
    expect(h).toContain("Loading the trains…");
    expect(h).toContain('<div class="tb-metrics-group" hidden="">');
    const done = bar(false);
    expect(done).not.toContain("tb-loading");
    expect(done).not.toContain("ld-icon");
    expect(done).not.toContain("aria-busy");
    expect(done).toContain('<div class="tb-metrics-group">');
  });

  test("origin inbound mode: BOARDED, ARRIVED, TOTAL labels, and Finish present", () => {
    const h = renderToStaticMarkup(
      <TimelineScrubber
        mapRef={{ current: null }}
        style={mapStyle("paper", "light")}
        direction="in"
        onCollapse={noop}
      />,
    );
    expect(h).toContain("BOARDED");
    expect(h).toContain("ARRIVED");
    expect(h).toContain("TOTAL");
    expect(h).not.toContain("DEPARTED");
    expect(h).toContain("Finish");
  });

  test("national mode: RUNNING and TRAINS labels, no ARRIVED, and Finish present in both", () => {
    // In TimelineScrubber, isNational is the 4th useState call (isPlaying, speed, isCollapsed, isNational).
    // Intercept the server dispatcher's useState to render the national mode branch.
    const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

    function NationalHarness() {
      const orig = internals.H.useState;
      let count = 0;
      internals.H.useState = (init: any) => {
        count++;
        if (count === 4) return [true, noop];
        return orig(init);
      };
      try {
        return TimelineScrubber({
          mapRef: { current: null },
          style: mapStyle("paper", "light"),
          direction: "out",
          onCollapse: noop,
        });
      } finally {
        internals.H.useState = orig;
      }
    }

    const h = renderToStaticMarkup(<NationalHarness />);

    // National labels
    expect(h).toContain("RUNNING");
    expect(h).toContain("TRAINS");
    expect(h).not.toContain("ARRIVED");
    expect(h).not.toContain("TOTAL");

    // Finish button is present in both origin and national
    expect(h).toContain("Finish");
  });
});
