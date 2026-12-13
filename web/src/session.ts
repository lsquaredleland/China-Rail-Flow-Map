/* This page load's session (lib/skin resolveSession) read from the real URL,
   storage and hostname, once. An explicit ?skin= is kept for the browser session
   (crfa-skin), so it survives navigation within the tab. */
import { resolveSession } from "./lib";
import type { Session } from "./lib";
import { session as sessionStore } from "./storage";

let page: Session | null = null;

export function pageSession(): Session {
  if (page) return page;
  let search = "";
  let host = "";
  try {
    search = window.location.search;
    host = window.location.hostname;
  } catch {
    /* no window (tests) */
  }
  page = resolveSession(search, sessionStore.get("crfa-skin"), host);
  if (new URLSearchParams(search).get("skin") !== null) sessionStore.set("crfa-skin", page.skin);
  return page;
}
