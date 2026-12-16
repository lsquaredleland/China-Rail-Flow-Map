// Usage: node scripts/cmp_pack.mjs <base_dir> <new_dir>
// Byte-compares every .br pack file in <base_dir> with <new_dir>. The files
// that carry the `build` provenance block (pipeline tree hash, dirty flag;
// the shared safetensors carries it in its `json` tensor) are compared again
// with that block removed, so a rebuild from
// uncommitted code still counts as identical. Exits 1 when any file differs
// or is missing. For a semantic diff of two packs use `secdiff --packs`.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { join } from "node:path";

const [a, b] = process.argv.slice(2);
if (!a || !b) {
  console.error("usage: node scripts/cmp_pack.mjs <base_dir> <new_dir>");
  process.exit(2);
}
// The starter files carry shared's build block too (docs/PACK_FORMAT.md "Starter files").
const PROV_FILES = new Set([
  "atlas-v2-shared.json.br",
  "atlas-v2-shared.safetensors.br",
  "china-flow-atlas-data-v2.json.br",
]);
const PROV = { has: (f) => PROV_FILES.has(f) || /^atlas-v2-starter-.*\.br$/.test(f) };
// Not in both by design: the combined v2 file is never shipped; the outline comes from
// pipeline/outline and the octi schematic from scripts/octi/build.sh (web/tests/geom.test.ts
// checks it matches), neither from rebuild_pack.sh.
const ONE_SIDED = new Set(["china-flow-atlas-data-v2.json.br", "china-outline.json.br", "atlas-v2-octi.json.br"]);
const stripJson = (text) => {
  const j = JSON.parse(text);
  delete j.build;
  if (j.shared) delete j.shared.build;
  return JSON.stringify(j);
};
// A safetensors file (the shared file, docs/PACK_FORMAT.md): its header, its
// `json` tensor without the build block, and every other tensor's bytes. A
// starter file's `shared` tensor is a shared file itself, compared the same way.
const stripSafetensors = (u8) => {
  const hl = Number(u8.readBigUInt64LE(0));
  const h = JSON.parse(u8.subarray(8, 8 + hl).toString("utf8"));
  const body = u8.subarray(8 + hl);
  const parts = Object.keys(h)
    .filter((k) => k !== "__metadata__")
    .sort()
    .map((k) => {
      const t = body.subarray(...h[k].data_offsets);
      const v = k === "json" ? stripJson(t.toString("utf8")) : k === "shared" ? stripSafetensors(t) : t.toString("base64");
      return k + ":" + v;
    });
  return JSON.stringify(h.__metadata__) + "\n" + parts.join("\n");
};
const strip = (buf) => {
  const u8 = brotliDecompressSync(buf);
  return u8[0] === 0x7b ? stripJson(u8.toString("utf8")) : stripSafetensors(u8);
};
let bad = 0;
for (const f of readdirSync(a).filter((f) => f.endsWith(".br")).sort()) {
  if (!existsSync(join(b, f))) {
    if (ONE_SIDED.has(f)) {
      console.log(`skip ${f} (only in ${a})`);
      continue;
    }
    console.log(`MISSING ${f}`);
    bad++;
    continue;
  }
  const x = readFileSync(join(a, f));
  const y = readFileSync(join(b, f));
  if (x.equals(y)) console.log(`same ${f}`);
  else if (PROV.has(f) && strip(x) === strip(y)) console.log(`same ${f} (build block ignored)`);
  else {
    console.log(`DIFF ${f}`);
    bad++;
  }
}
console.log(bad ? `FAIL: ${bad} file(s) differ` : "PASS: pack identical");
process.exit(bad ? 1 : 0);
