/* The starter files (atlas-v2-starter-<city>.safetensors, docs/PACK_FORMAT.md
   "Starter files"): a safetensors container `crfm-starter-1` whose metadata
   is the starter header and whose two U8 tensors are the starter's shared
   part as a crfm-geom-2 shared file and its out-map part as a crfm-flows-1
   file. Nothing new to decode: each part goes through the full files'
   decoder. The writer: pipeline/pack/src/starter.rs (`encode`). */
import { readContainer, decodeSharedFile } from "./geomCodec";
import { decodeFlowMap } from "./flows";
import { fail } from "./guards";

/** `__metadata__.format` of a starter file. */
const STARTER_FORMAT = "crfm-starter-1";

/** The starter's value (unchecked: the caller narrows it with
    requireStarter): `{fmt, starter: {origin, zh, en}, shared, out_map}`,
    the out-map's flow section ids already absolute (decodeFlowMap). */
export async function decodeStarterFile(u8: Uint8Array, url: string): Promise<unknown> {
  try {
    const { meta, tensors } = readContainer(u8, STARTER_FORMAT);
    const get = (k: string): Uint8Array => tensors.get(k) ?? fail(url, `no ${k} tensor`);
    const out_map = decodeFlowMap(get("out_map"), "out-map", url);
    const shared = await decodeSharedFile(get("shared"));
    return {
      fmt: Number(meta["fmt"]),
      starter: { origin: Number(meta["origin"]), zh: meta["zh"], en: meta["en"] },
      shared,
      out_map,
    };
  } catch (e) {
    if (e instanceof Error && !e.message.startsWith(url)) e.message = `${url}: ${e.message}`;
    throw e;
  }
}
