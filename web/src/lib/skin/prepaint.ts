/* The pre-paint script's skin tables, generated from the manifest. bundle.mjs
   writes them into index.template.html in place of the placeholder line, and
   the session test runs the filled-in script against resolveSession.
     SKINS: per skin, [its only mode ("" when it has both), its default screen
            effect ("" for none), its stylesheet path ("" for none)];
     HOSTS: host -> the skin a visit there starts in. */
import { SKIN_MANIFEST } from "./manifest";
import type { SkinId } from "./types";

const PLACEHOLDER = "/*__SKIN_TABLES__*/";

/** `html` with the placeholder line replaced by the two table lines, at its
    indentation. `cssHref(id)` is the path of a skin's built stylesheet. */
export function fillSkinTables(html: string, cssHref: (id: SkinId) => string): string {
  const m = /^([ \t]*)\/\*__SKIN_TABLES__\*\/$/m.exec(html);
  if (!m) throw new Error(`template is missing the ${PLACEHOLDER} placeholder line`);
  // Object.keys is typed string[]; SKIN_MANIFEST is keyed by SkinId.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const ids = Object.keys(SKIN_MANIFEST) as SkinId[];
  const skins = ids.map((id) => {
    // An id is a bare object key here, a folder name and a data-skin value.
    if (!/^[a-z][a-z0-9]*$/.test(id)) throw new Error(`skin id ${JSON.stringify(id)} is not [a-z][a-z0-9]*`);
    const e = SKIN_MANIFEST[id];
    const row = [e.mode ?? "", e.fx ?? "", e.css ? cssHref(id) : ""];
    return `${id}: [${row.map((s) => JSON.stringify(s)).join(", ")}]`;
  });
  const hosts = ids.flatMap((id) => SKIN_MANIFEST[id].hosts.map((h) => `${JSON.stringify(h)}: ${JSON.stringify(id)}`));
  const obj = (parts: string[]) => (parts.length ? `{ ${parts.join(", ")} }` : "{}");
  const lines = [`var SKINS = ${obj(skins)};`, `var HOSTS = ${obj(hosts)};`];
  return html.replace(m[0], () => lines.map((l) => m[1] + l).join("\n"));
}
