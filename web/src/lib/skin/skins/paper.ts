/* Paper: the original look, light and dark. Lines coloured by volume, cities
   as discs coloured by fastest travel time, round caps and joints. */
import type { Palette, RampStop } from "../../../types";
import { palette } from "../../palette";
import { LINE_COLOR, NODE_COLOR, NODE_SIZE } from "../encodings";
import { ink, palInks, pick } from "../inks";
import type { SkinDef } from "../types";

/* The saffron band of the time ramp, and its night lift on cards. */
const SAFFRON: readonly number[] = [227, 166, 63];
const SAFFRON_CARD_NIGHT: [number, number, number] = [240, 184, 90];

export const PAPER: SkinDef = {
  id: "paper",
  modes: ["light", "dark"],
  defaultMode: "light",
  fx: null,
  offersGeom: false,
  build(mode) {
    const dark = mode === "dark";
    const pal = palette(dark);
    const cardPal: Palette = dark
      ? {
          ...pal,
          ramp: pal.ramp.map(
            ([t, c]) =>
              [
                t,
                c[0] === SAFFRON[0] && c[1] === SAFFRON[1] && c[2] === SAFFRON[2] ? SAFFRON_CARD_NIGHT : c,
              ] as RampStop,
          ),
        }
      : pal;
    return {
      pal,
      cardPal,
      ink: {
        ...palInks(pal),
        ferry: pick(mode, "#0284C7", "#38BDF8"),
        ferryHi: pick(mode, "#0284C7", "#7DD3FC"),
        ripple: pick(mode, "#D97706", "#F59E0B"),
        ring: pick(mode, "#111111", "#EDEDEA"),
        originFill: pick(mode, "#111111", "#EDEDEA"),
        originEdge: pick(mode, "#ffffff", "#1A1B1E"),
        originMark: pick(mode, "#ffffff", "#1A1B1E"),
        labelBox: pick(mode, "#ffffff", "#1A1B1E"),
        labelBoxEdge: pick(mode, "#111111", "#EDEDEA"),
        labelBoxText: pick(mode, "#111111", "#EDEDEA"),
        trainHs: ink("#F59E0B"),
        trainConv: ink("#06B6D4"),
        trainOther: ink("#E2E8F0"),
        trainCore: ink("#ffffff"),
        tagPlate: ink("rgba(15, 23, 42, 0.90)"),
        tagText: ink("#FFFFFF"),
        badgeHs: ink("#F59E0B"),
        badgeConv: ink("#0284C7"),
        badgeText: ink("#fff"),
        statusDwell: ink("#F59E0B"),
        statusArrived: ink("#10B981"),
        statusMuted: ink("#9CA3AF"),
        rushPeak: pick(mode, "#C8302A", "#E54035"),
        rushDone: ink("#10B981"),
        rushNight: pick(mode, "#9CA3AF", "#6B7280"),
        rushTail: pick(mode, "#D97706", "#F59E0B"),
        rushRegular: pick(mode, "#6B7280", "#4B5563"),
        bandLabelOnDark: ink("#ffffff"),
        bandLabelOnLight: ink("#111111"),
      },
      // Paper colours lines by volume; this ramp (the time bands' colours) is
      // used only if paper ever picks the speedLimit line colour.
      speedBands: {
        bands: ["#8E1B17", "#C8302A", "#14746F", dark ? "#8F9CF2" : "#34488C"],
        untagged: pal.network,
      },
      alpha: {
        context: dark ? 0.16 : 0.18,
        isoFlow: dark ? 0.06 : 0.08,
        isoChord: dark ? 0.05 : 0.08,
        isoInfra: dark ? 0.08 : 0.1,
        contextInfra: dark ? 0.18 : 0.2,
        natCityFill: dark ? 0.4 : 0.35,
      },
      line: { capRounded: true, jointRounded: true },
      flowJoin: "section",
      glow: null,
      marker: { shape: "circle", edgeWidth: dark ? 3.0 : 1.5, minRadius: 0 },
      font: {
        family: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans SC', sans-serif",
        tag: "monospace",
        caps: false,
        load: [],
      },
      enc: {
        lineColor: LINE_COLOR.volume,
        nodeColor: NODE_COLOR.timeBand,
        natNodeColor: NODE_COLOR.flat,
        nodeSize: NODE_SIZE.stationRadius,
        natNodeSize: NODE_SIZE.natCityRadius,
      },
    };
  },
};
