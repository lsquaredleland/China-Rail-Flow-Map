/* The parts of deck.gl and luma.gl this map cannot reach, left out of the lazy
   map build (an esbuild plugin for bundle.mjs). The packages are not patched.

   The map draws with WebGL2 only (D9), holds all its data in memory, runs its
   own camera and pointer handling (DeckHost passes `controller: false`, no
   onHover / onClick) and animates without deck's prop transitions. Each stub
   throws if deck calls for the real thing, except the gesture one: deck makes
   an EventManager whatever the app does, so that one has to be silent.

   CHECKED names the versions the stubs were read against. An upgrade stops the
   build: look at the call sites again, run `just smoke` and the `just shots`
   compare, then update it. */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CHECKED = {
  "@deck.gl/core": "9.4.2",
  "@luma.gl/core": "9.4.2",
  "@loaders.gl/core": "4.5.4",
  "mjolnir.js": "3.1.1",
};

const gone = (what) => `throw new Error("${what}: left out of the build (web/tools/deck-trim.mjs)");`;

/** Files of @deck.gl/core/dist, by path. */
const FILES = {
  // Built only for a WebGPU device; the one way to @luma.gl/gpgpu.
  "lib/attribute/attribute-buffer-groups.js": `export default class AttributeBufferGroups { constructor() { ${gone("WebGPU buffer groups")} } }`,
  // The only importer of the fp64 and transform shaders too.
  "lib/attribute/attribute-transition-manager.js": `export default class AttributeTransitionManager {
    finalize() {}
    update({ transitions }) { if (transitions && Object.keys(transitions).length) { ${gone("layer transitions")} } }
    hasAttribute() { return false; }
    getAttributes() { return {}; }
    run() { return false; }
  }`,
};
// Each View class names its controller, built only when a view asks for one.
for (const c of ["orthographic", "map", "orbit", "first-person", "globe", "terrain"])
  FILES[`controllers/${c}-controller.js`] =
    `export default class NoController { constructor() { ${gone("deck.gl controllers")} } }`;

const PACKAGES = {
  "@loaders.gl/core": `export function registerLoaders() {} export function load() { ${gone("data given as a URL")} }`,
  "@loaders.gl/images": "export const ImageLoader = {};",
  "mjolnir.js": `class Recognizer { constructor(options) { this.options = options; } }
    export { Recognizer as Pan, Recognizer as Pinch, Recognizer as Tap, Recognizer as DoubleClickDrag };
    export class EventManager { on() {} off() {} watch() {} setElement() {} destroy() {} }`,
};

export function deckTrim() {
  const wgsl = [];
  const used = new Set();
  return {
    name: "deck-trim",
    setup(b) {
      b.onStart(() => {
        const errors = [];
        for (const [name, want] of Object.entries(CHECKED)) {
          const { version } = JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8"));
          if (version !== want)
            errors.push({
              text: `${name} is ${version}, tools/deck-trim.mjs was checked with ${want}: see its header`,
            });
        }
        return { errors };
      });
      // deck.gl ships each shader twice: GLSL for WebGL2 and WGSL for WebGPU.
      // The WGSL files only export shader text (or a function that returns it),
      // so they are built with that text empty.
      b.onLoad({ filter: /node_modules[\\/]@(deck|luma)\.gl[\\/].*wgsl[\w-]*\.js$/ }, async ({ path }) => {
        // The WGSL assembler and generator are code the GLSL path shares imports with.
        if (/[\\/]shader-(assembly|generator)[\\/]/.test(path)) return;
        const exports = Object.entries(await import(pathToFileURL(path).href));
        const bad = exports.find(
          ([name, v]) => typeof v !== "string" && !(typeof v === "function" && name.endsWith("WGSL")),
        );
        if (bad || !exports.length)
          throw new Error(`${path}: expected only WGSL text, found ${bad?.[0] ?? "no exports"}`);
        wgsl.push(path);
        const empty = (v) => (typeof v === "string" ? '""' : '() => ""');
        return {
          contents: exports
            .map(([name, v]) => `export ${name === "default" ? "default" : `const ${name} =`} ${empty(v)};`)
            .join("\n"),
        };
      });
      b.onLoad({ filter: /node_modules[\\/]@deck\.gl[\\/]core[\\/]dist[\\/]/ }, ({ path }) => {
        const file = path.replaceAll("\\", "/").split("/@deck.gl/core/dist/")[1];
        if (!FILES[file]) return;
        used.add(file);
        return { contents: FILES[file] };
      });
      b.onResolve({ filter: /^(@loaders\.gl\/|mjolnir\.js$)/ }, ({ path }) => {
        if (!PACKAGES[path]) return;
        used.add(path);
        return { path, namespace: "deck-trim" };
      });
      b.onLoad({ filter: /.*/, namespace: "deck-trim" }, ({ path }) => ({ contents: PACKAGES[path] }));
      b.onEnd(() => {
        const unused = [...Object.keys(FILES), ...Object.keys(PACKAGES)].filter((k) => !used.has(k));
        if (!wgsl.length) unused.push("the WGSL files");
        return { errors: unused.map((k) => ({ text: `tools/deck-trim.mjs: ${k} is no longer in the build` })) };
      });
    },
  };
}
