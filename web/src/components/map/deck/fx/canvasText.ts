/* Canvas text in the style's screen effect. With the CRT look on, glyphs get
   the same misconvergence ghosts as the page's CSS text-shadow (red 0.09em
   left, green 0.075em right, a 0.22em bloom), which a CSS filter on the
   canvas cannot give text inside an opaque label box. */
import type { Fx } from "../../../../lib/skin";

/** ctx.fillText, with the effect's ghosts when `fx` is "crt". */
export function fillText(ctx: CanvasRenderingContext2D, fx: Fx, text: string, x: number, y: number, fs: number): void {
  if (fx !== "crt") {
    ctx.fillText(text, x, y);
    return;
  }
  const fill = ctx.fillStyle;
  const a = ctx.globalAlpha;
  ctx.globalAlpha = a * 0.85;
  ctx.fillStyle = "rgb(255,30,40)";
  ctx.fillText(text, x - Math.min(0.09 * fs, 2.2), y);
  ctx.globalAlpha = a * 0.65;
  ctx.fillStyle = "rgb(60,255,90)";
  ctx.fillText(text, x + Math.min(0.075 * fs, 1.8), y);
  ctx.globalAlpha = a;
  ctx.fillStyle = fill;
  ctx.shadowColor = "rgba(255,140,40,0.5)";
  ctx.shadowBlur = Math.min(0.22 * fs, 5) * 2;
  ctx.fillText(text, x, y);
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
}
