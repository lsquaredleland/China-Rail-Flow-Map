/* The CRT look's web font: Hershey Simplex (A. V. Hershey's plotter
   lettering, AVHershey-OTF, CC0/WTFPL), self-hosted in public/fonts. It is
   registered as 'CRT Face' only when the session draws the CRT look, so
   otherwise the terminal font stack's first entry is absent and Share Tech
   Mono draws. Call once before the first render. */
import type { Fx } from "./types";

export function registerFxFont(fx: Fx): void {
  if (fx !== "crt" || typeof document === "undefined" || !document.fonts || typeof FontFace === "undefined") return;
  const face = new FontFace("CRT Face", "url(fonts/AVHersheySimplexMedium.otf)");
  document.fonts.add(face);
  face.load().catch(() => {});
}
