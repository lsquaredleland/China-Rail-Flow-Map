/* The track geometry a session draws, as one adapter the loader applies to
   each pack as it arrives: identity for real (OSM) geometry, the octi
   schematic's swaps otherwise (./octi). Chosen once per page load
   (Session.geom); nothing else in the client tests the geometry. */
import type { DecodedOutline, LengthsData, NationalTrainsPack, NetworkData, RawOrigin, SharedData } from "../../types";
import { prepOutline } from "../decode";
import { applyOcti, applyOctiLengths, applyOctiOrigins, applyOctiTrains, octiNetwork, requireOcti } from "./octi";
import type { OctiPack } from "./octi";

export { OCTI_URL, urlWithGeom } from "./octi";
export type { OctiPack } from "./octi";

export interface GeomAdapter {
  /** The shared pack on this geometry (throws a FmtError on a mismatch). */
  shared(d: SharedData): SharedData;
  /** The lengths file (throats, track lengths) on this geometry. */
  lengths(l: LengthsData): LengthsData;
  /** The decoded coastline on this geometry's plane (the schematic ships its own). */
  outline(o: DecodedOutline): DecodedOutline;
  /** This geometry's own backdrop network, or null to load the pack's file. */
  network(): NetworkData | null;
  /** The origins' own points on this geometry, in place (`shared` already adapted). */
  origins(origins: RawOrigin[], shared: SharedData): void;
  /** The national trains' extra throat pieces on this geometry. */
  trains(t: NationalTrainsPack): NationalTrainsPack;
}

/** Real geometry: every pack as shipped. */
export const REAL_GEOM: GeomAdapter = {
  shared: (d) => d,
  lengths: (l) => l,
  outline: (o) => o,
  network: () => null,
  origins: () => {},
  trains: (t) => t,
};

/** The octi schematic from its pack. */
export function octiGeom(o: OctiPack): GeomAdapter {
  let outline: DecodedOutline | null = null;
  return {
    shared(d) {
      requireOcti(o, d);
      return applyOcti(d, o);
    },
    lengths: (l) => applyOctiLengths(l, o),
    outline: () => (outline ??= prepOutline(o.outline)),
    network: () => octiNetwork(o),
    origins(origins) {
      applyOctiOrigins(origins, o);
    },
    trains: (t) => applyOctiTrains(t, o),
  };
}
