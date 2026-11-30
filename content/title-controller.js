/**
 * Smart Tab Renamer - Content Title Controller
 * Keeps the chosen title on a page and tells the background script what the
 * page itself wants to be called.
 *
 * Two titles are kept strictly apart:
 *   pageTitle      what the page set for itself. This is what %title% means.
 *   enforcedTitle  what the tab should show, decided by the background script.
 *
 * A title written by this script is never reported back as the page's title.
 * Mixing the two is what turns "GH - Repo" into "GH - GH - Repo".
 */
(() => {
  "use strict";

  // Prevent multiple injections
  if (window.__smartTabRenamerInjected) return;
  window.__smartTabRenamerInjected = true;

  // This script runs in every page, so it must keep working without a logger
  const noop = () => {};
  const log = window.SmartTabLog
    ? window.SmartTabLog.create("Content")
    : { debug: noop, info: noop, warn: noop, error: noop };
  const sanitize =
    window.SmartTabTitleSanitize &&
    typeof window.SmartTabTitleSanitize.sanitize === "function"
      ? window.SmartTabTitleSanitize.sanitize.bind(window.SmartTabTitleSanitize)
      : (value) => (value == null ? "" : String(value));

  // Left on <html> so that a new copy of this script (after the extension is
  // reloaded or updated) can tell its predecessor's title from the page's own.
  const MARKER = "data-smart-tab-renamer";

  // If a page fights back and re-sets its title in a tight loop, stop
  // restoring ours for a moment instead of freezing the tab.
  const REAPPLY_WINDOW_MS = 1000;
  const REAPPLY_LIMIT = 20;
  const REAPPLY_PAUSE_MS = 3000;

  let enforcedTitle = null;
  let pageTitle = "";
  let ready = false; // True once the page's own title can be read
  let observer = null;
  let reapplyTimes = [];
  let pausedUntil = 0;

  // document.title collapses whitespace when read; compare titles the same way
  function norm(title) {
    return String(title == null ? "" : title)
      .replace(/[\t\n\f\r ]+/g, " ")
      .trim();
  }

  function readMarker() {
    try {
      const raw = document.documentElement.getAttribute(MARKER);
      const data = raw ? JSON.parse(raw) : null;
      return data && typeof data.page === "string" ? data : null;
    } catch (err) {
      return null;
    }
  }

  function writeMarker(applied) {
    try {
      document.documentElement.setAttribute(
        MARKER,
        JSON.stringify({ page: pageTitle, applied }),
      );
    } catch (err) {
      log.debug("Could not record the page's own title:", err);
    }
  }

  function clearMarker() {
    try {
      document.documentElement.removeAttribute(MARKER);
    } catch (err) {
      // Nothing to clean up
    }
  }

  function writeTitle(title) {
    const safe = sanitize(title);
    if (!safe) return;
    try {
      writeMarker(safe);
      document.title = safe;
    } catch (err) {
      log.warn("Could not set the tab title:", err);
    }
  }

  function applyEnforcedTitle() {
    if (!enforcedTitle || !ready) return;
    if (norm(document.title) === norm(enforcedTitle)) return;
    writeTitle(enforcedTitle);
  }

  /**
   * Stops enforcing and puts the page's own title back.
   */
  function releaseTitle() {
    if (enforcedTitle) log.debug("Title released; back to", pageTitle);
    enforcedTitle = null;
    clearMarker();
    if (ready && norm(document.title) !== norm(pageTitle)) {
      try {
        document.title = pageTitle;
      } catch (err) {
        log.warn("Could not restore the page's title:", err);
      }
    }
  }

  /**
   * Restores the enforced title after the page changed it, unless the page
   * is changing it so fast that restoring would become a tight loop.
   */
  function reapplyGuarded() {
    const now = Date.now();
    if (now < pausedUntil) return;

    reapplyTimes = reapplyTimes.filter((t) => now - t < REAPPLY_WINDOW_MS);
    reapplyTimes.push(now);
    if (reapplyTimes.length > REAPPLY_LIMIT) {
      pausedUntil = now + REAPPLY_PAUSE_MS;
      reapplyTimes = [];
      log.warn(
        "This page keeps changing its title; pausing for a moment before restoring the chosen one",
      );
      setTimeout(applyEnforcedTitle, REAPPLY_PAUSE_MS);
      return;
    }
    applyEnforcedTitle();
  }

  /**
   * Tells the background script the page's own title and applies the answer:
   * a title to show, or null when nothing applies to this page any more.
   */
  function reportPageTitle() {
    browser.runtime
      .sendMessage({
        action: "TAB_TITLE_MUTATED",
        payload: { newTitle: pageTitle },
      })
      .then((response) => {
        if (!response || !("enforcedTitle" in response)) return;
        if (response.enforcedTitle) {
          enforcedTitle = response.enforcedTitle;
          applyEnforcedTitle();
        } else if (enforcedTitle) {
          releaseTitle();
        }
      })
      .catch((err) => {
        // Expected when the extension was reloaded or the background is asleep
        log.debug("Background script not reachable:", err);
      });
  }

  /**
   * Runs whenever the document's title may have changed.
   */
  function onTitleChanged() {
    const current = sanitize(document.title);

    // Our own write, or the page happens to agree: nothing to do
    if (enforcedTitle && norm(current) === norm(enforcedTitle)) return;

    // Written by another copy of this script (two can overlap briefly when
    // the extension is reloaded). That is not the page's doing either; if it
    // were taken for the page's title, the copies would rename each other's
    // titles in turn.
    const marker = readMarker();
    if (marker && norm(current) === norm(marker.applied)) return;

    // Anything else was set by the page itself. Some pages build a new title
    // from the one they read back, for example "(1) " + document.title. What
    // they read is the title this script put there, so take that part out
    // again; otherwise the rule's text would be added a second time.
    let own = norm(current);
    const shown = norm(enforcedTitle);
    if (shown && own.includes(shown)) {
      own = norm(own.replace(shown, norm(pageTitle)));
    }

    if (own !== norm(pageTitle)) {
      pageTitle = own;
      log.debug("The page set its title to", pageTitle);
      if (enforcedTitle) writeMarker(enforcedTitle);
      reportPageTitle();
    }
    if (enforcedTitle) reapplyGuarded();
  }

  function startObserver() {
    try {
      if (observer) observer.disconnect();
      observer = new MutationObserver(onTitleChanged);
      // The whole <head> is watched, not one <title> element, because pages
      // sometimes replace the element instead of changing its text.
      observer.observe(document.head || document.documentElement, {
        subtree: true,
        characterData: true,
        childList: true,
      });
    } catch (err) {
      // Some documents (XML, images) have no usable <title>
      log.warn("Could not watch this page's title:", err);
    }
  }

  function init() {
    if (ready) return;

    // Until now this script has written nothing, so the title in the document
    // is the page's own, unless an earlier copy of this script left its mark.
    const marker = readMarker();
    const current = sanitize(document.title);
    pageTitle = sanitize(
      marker && norm(current) === norm(marker.applied) ? marker.page : current,
    );

    ready = true;
    startObserver();
    applyEnforcedTitle(); // A title that arrived before the page was ready
    reportPageTitle();
  }

  // Runtime Message Receiver
  browser.runtime.onMessage.addListener((message) => {
    if (!message || !message.action) return undefined;
    const payload = message.payload || {};

    try {
      switch (message.action) {
        case "ENFORCE_TITLE": {
          const safe = sanitize(payload.title);
          enforcedTitle = safe || null;
          log.debug("Title to keep:", enforcedTitle);
          applyEnforcedTitle();
          break;
        }

        case "CLEAR_TITLE": {
          releaseTitle();
          break;
        }

        // The background script forgets tabs when Firefox suspends it, and
        // asks here for the page's own title when it needs it again.
        case "GET_PAGE_TITLE": {
          return Promise.resolve({ title: sanitize(pageTitle), ready });
        }

        case "PROMPT_MANUAL_RENAME": {
          const input = window.prompt(
            "Smart Tab Renamer - Enter new title for this tab:",
            document.title,
          );
          if (input !== null) {
            browser.runtime
              .sendMessage({
                action: "MANUAL_RENAME_SUBMIT",
                payload: {
                  url: window.location.href,
                  newTitle: input.trim(),
                },
              })
              .then((response) => {
                if (response && response.error) {
                  log.error("The tab could not be renamed:", response.error);
                }
              })
              .catch((err) => log.error("The tab could not be renamed:", err));
          }
          break;
        }

        default:
          log.debug("Ignored message:", message.action);
      }
    } catch (err) {
      log.error(`Handling "${message.action}" failed:`, err);
    }
    return undefined;
  });

  // A page restored from the back/forward cache may have missed rule changes
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && ready) reportPageTitle();
  });

  // Startup hook
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
