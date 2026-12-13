/* Terminal: a dark-only vector-terminal look built on paper's night style. A
   near-black ground, navy land under a blue hairline outline, amber labels
   and box cities, lines coloured by posted speed limit, cyan trains. Angular
   (chained flows, mitred joints, square ends) with a faint glow under the
   flows, monospace capitals on the canvas, and the CRT look by default. The
   panels around the map are styled by styles/skins/terminal. */
import type { Palette } from "../../../types";
import { LINE_COLOR, NODE_COLOR, NODE_SIZE } from "../encodings";
import { ink, palInks } from "../inks";
import type { SkinDef } from "../types";
import { PAPER } from "./paper";

const GROUND = "#04060C";
const AMBER = "#FF8F40";
const WHITE = "#EAF2FF";
const CYAN = "#3FE6FF";
const SOFT = "#8DA2CC";
const ACTIVE = "#FFC21A";

/* 'CRT Face' (Hershey Simplex) is registered only with the CRT look on
   (skin/fx registerFxFont); otherwise the stack starts at Share Tech Mono. */
const MONO = "'CRT Face', 'Share Tech Mono', 'Noto Sans SC', ui-monospace, monospace";

export const TERMINAL: SkinDef = {
  id: "terminal",
  modes: ["dark"],
  defaultMode: "dark",
  fx: "crt",
  offersGeom: true,
  build() {
    const base = PAPER.build("dark");
    const pal: Palette = {
      ...base.pal,
      paper: GROUND,
      network: "#101A36",
      graticule: "rgba(42,92,255,0.16)",
      flowHi: WHITE,
      chord: "#3A4A6E",
      // City boxes: a dark well under a soft blue-grey edge, so they read as
      // stations and not as one more amber (200-299 km/h) line.
      dot: "rgba(4,6,12,0.5)",
      dotEdge: SOFT,
      label: AMBER,
      labelHalo: "rgba(4,6,12,0.92)",
      origin: WHITE,
      outline: "rgba(42,92,255,0.70)",
      landFill: "#070C1C",
    };
    return {
      pal,
      cardPal: pal,
      ink: {
        ...base.ink,
        ...palInks(pal),
        ring: ink(WHITE),
        originFill: ink(WHITE),
        originEdge: ink(GROUND),
        originMark: ink(GROUND),
        labelBox: ink(GROUND),
        labelBoxEdge: ink(AMBER),
        labelBoxText: ink(AMBER),
        trainHs: ink(CYAN),
        trainConv: ink(CYAN),
        trainOther: ink(CYAN),
        rushPeak: ink(ACTIVE),
        rushDone: ink("#7CF04A"),
        rushNight: ink(SOFT),
        rushTail: ink(AMBER),
        rushRegular: ink(SOFT),
      },
      // 300+, 200-299, 120-199, <120 (one colour for 200-299: the owner's call)
      speedBands: { bands: ["#F4FFE8", "#FFD43B", "#FF3D8B", "#7A5CFF"], untagged: "#3A4A6E" },
      // The city fill carries its own alpha (pal.dot), so the national boxes take it as is.
      alpha: { ...base.alpha, natCityFill: 1 },
      // Flows are chained (sections of one colour and width form one path, so
      // corners are true mitres with no seams) and their ends are cut square;
      // everything else drawn with style.line (train tails, highlights) is
      // flat and mitred.
      line: { capRounded: false, jointRounded: false },
      flowJoin: "chain",
      glow: { widthScale: 1.3, minPixels: 3, alpha: 0.12 },
      marker: { shape: "box", edgeWidth: 1, minRadius: 5 },
      font: { family: MONO, tag: MONO, caps: true, load: ["16px 'Share Tech Mono'", "16px 'CRT Face'"] },
      enc: {
        lineColor: LINE_COLOR.speedLimit,
        nodeColor: NODE_COLOR.flat,
        natNodeColor: NODE_COLOR.flat,
        nodeSize: NODE_SIZE.stationRadius,
        natNodeSize: NODE_SIZE.natCityRadius,
      },
    };
  },
};
