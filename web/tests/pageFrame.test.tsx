// The page frame (bundle.mjs): the app must render without a browser, as the
// default visit's opening screen, so the build can put it in the page.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";

test("the app renders to static HTML as an outbound origin visit still loading", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toStartWith('<div class="stage"><header>');
  expect(html).toContain('id="modeOrigin" type="button" aria-pressed="true"');
  expect(html).toContain('id="dirOut" type="button" aria-pressed="true"');
  expect(html).toContain("Unfolding the timetable…");
  expect(html).not.toContain("<script");
});
