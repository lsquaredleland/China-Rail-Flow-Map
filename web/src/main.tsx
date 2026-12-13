import { createRoot } from "react-dom/client";
import { registerFxFont } from "./lib";
import { pageSession } from "./session";
import App from "./App";
import { initFpsMeter } from "./lib/fpsMeter";
import { initAnalytics } from "./lib/analytics";

initFpsMeter();
initAnalytics();
const rootEl = document.getElementById("root");
if (rootEl) {
  registerFxFont(pageSession().fx);
  createRoot(rootEl).render(<App />);
}
