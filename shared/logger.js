/**
 * Smart Tab Renamer - Logger
 * One place for console output, with a consistent prefix and four levels:
 *
 *   error  an action failed and did not complete
 *   warn   something went wrong, but a fallback was used and work continued
 *   info   events worth seeing once (start-up, rules reloaded, import, reset)
 *   debug  step-by-step detail for diagnosing a problem
 *
 * error, warn and info are always written. debug is written only while
 * "Debug logging" is turned on in Preferences, so normal use stays quiet.
 * Messages go to the browser console only; nothing leaves the browser.
 *
 * Usage:  const log = window.SmartTabLog.create("Storage");
 *         log.debug("Saved rules", count);
 */
(() => {
  "use strict";

  const PREFIX = "SmartTabRenamer";
  // Kept in local storage: debugging is per device and must not sync
  const DEBUG_KEY = "debugLogging";

  let debugEnabled = false;

  async function loadDebugFlag() {
    try {
      const stored = await browser.storage.local.get(DEBUG_KEY);
      const raw = stored && stored[DEBUG_KEY];
      debugEnabled = raw === true;
      // First run or a bad stored value stays off; persist the quiet default
      if (raw !== true && raw !== false) {
        await browser.storage.local.set({ [DEBUG_KEY]: false });
      }
    } catch (err) {
      // Storage is unavailable; stay at the quiet default
      debugEnabled = false;
    }
  }

  // Resolves once the saved setting has been read
  const ready = loadDebugFlag();

  // Follow the setting live, so no reload is needed after changing it
  try {
    browser.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[DEBUG_KEY]) {
        debugEnabled = changes[DEBUG_KEY].newValue === true;
      }
    });
  } catch (err) {
    // No storage events here; the value read at start-up is used
  }

  /**
   * Returns a logger whose messages are tagged with the given module name.
   */
  function create(scope) {
    const tag = `[${PREFIX}:${scope}]`;
    return {
      debug(...args) {
        if (debugEnabled) console.debug(tag, ...args);
      },
      info(...args) {
        console.info(tag, ...args);
      },
      warn(...args) {
        console.warn(tag, ...args);
      },
      error(...args) {
        console.error(tag, ...args);
      },
    };
  }

  async function setDebugEnabled(enabled) {
    debugEnabled = Boolean(enabled);
    await browser.storage.local.set({ [DEBUG_KEY]: debugEnabled });
  }

  window.SmartTabLog = {
    create,
    ready,
    isDebugEnabled: () => debugEnabled,
    setDebugEnabled,
  };
})();
