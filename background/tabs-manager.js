/**
 * Smart Tab Renamer - Tabs Manager
 * Tracks per-tab states, handles manual overrides, queries bookmark titles,
 * and communicates persistent titles to content scripts.
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Tabs");

  class TabsManager {
    constructor() {
      // Map of tabId -> { manualName, calculatedTitle, originalTitle, url }
      // This is stopped whenever Firefox suspends the background page, so nothing
      // here may be relied on. In particular, the page's own title is always
      // taken from the page's content script (see getPageTitle).
      this.tabStates = new Map();
    }

    getTabState(tabId) {
      if (!this.tabStates.has(tabId)) {
        this.tabStates.set(tabId, {
          manualName: null,
          calculatedTitle: null,
          originalTitle: "",
          url: "",
        });
      }
      return this.tabStates.get(tabId);
    }

    /**
     * Asks the page's content script for the title the page set for itself.
     * @returns {Promise<{title: string, ready: boolean}|null>} null when the
     *   page cannot be reached (still loading, or a restricted page).
     */
    async fetchPageTitle(tabId) {
      try {
        const info = await browser.tabs.sendMessage(tabId, {
          action: "GET_PAGE_TITLE",
        });
        if (info && typeof info.title === "string") return info;
      } catch (err) {
        // Expected while a tab is still loading, or on a restricted page
        log.debug("Tab", tabId, "cannot be asked for its title yet:", err);
      }
      return null;
    }

    /**
     * The page's own title, for %title% in a rule.
     *
     * tab.title must NOT be used for this: once a tab has been renamed,
     * tab.title is the renamed title, and feeding it back into the rule adds
     * the rule's text again each time ("GH - GH - GH - Repo").
     *
     * @param {string} [reported] The title, when the content script just sent it.
     * @returns {Promise<string|null>} null when it is not known yet.
     */
    async getPageTitle(tab, reported) {
      const state = this.getTabState(tab.id);
      if (typeof reported === "string") {
        state.originalTitle = reported;
        return reported;
      }

      const info = await this.fetchPageTitle(tab.id);
      // Not reachable, or the page has not set a title yet. Either way the
      // content script reports the title as soon as it has one.
      if (!info || (!info.ready && !info.title)) return null;

      state.originalTitle = info.title;
      return info.title;
    }

    /**
     * Works out the title a tab should show.
     * Never throws: a failure is logged and treated as "no title".
     *
     * @param {Object} tab A tabs.Tab object.
     * @param {Object} [options]
     * @param {string} [options.pageTitle] The page's own title, when known.
     * @returns {Promise<{title: string|null, waiting: boolean}>}
     *   title    the title to show, or null to leave the tab alone
     *   waiting  true when a rule matches but the page's own title is not
     *            known yet; the tab is updated once the page reports it
     */
    async resolve(tab, { pageTitle } = {}) {
      const nothing = { title: null, waiting: false };
      if (
        !tab ||
        !tab.id ||
        !tab.url ||
        tab.url.startsWith("about:") ||
        tab.url.startsWith("moz-extension:")
      ) {
        return nothing;
      }

      const state = this.getTabState(tab.id);
      state.url = tab.url;

      try {
        const prefs = await window.SmartTabStorage.getPreferences();

        // Tier 1: Check Manual Tab Name Override
        const storedManual = await window.SmartTabStorage.getManualName(
          tab.url,
        );
        const activeManual = state.manualName || storedManual;
        if (storedManual) {
          // Keeps the name from being auto-cleaned while the page is still used
          window.SmartTabStorage.touchManualName(tab.url).catch((err) =>
            log.debug("Could not record the visit for", tab.url, err),
          );
        }
        if (activeManual) {
          state.calculatedTitle = activeManual;
          log.debug("Tab", tab.id, "uses its manual name:", activeManual);
          return { title: activeManual, waiting: false };
        }

        // Tier 2: Check Bookmark Name (if enabled in user preferences)
        if (prefs.useBookmarkTitle && browser.bookmarks) {
          try {
            const bookmarks = await browser.bookmarks.search({ url: tab.url });
            if (bookmarks && bookmarks.length > 0 && bookmarks[0].title) {
              state.calculatedTitle = bookmarks[0].title;
              log.debug(
                "Tab",
                tab.id,
                "uses its bookmark name:",
                bookmarks[0].title,
              );
              return { title: bookmarks[0].title, waiting: false };
            }
          } catch (err) {
            // Some addresses cannot be searched; carry on with the rules
            log.warn("Bookmark lookup failed for", tab.url, err);
          }
        }

        // Tier 3: Apply Matching Rule
        const match = window.SmartTabRulesEngine.findMatchingRule(
          tab.url,
          tab.cookieStoreId,
        );

        if (match) {
          // Only ask the page for its title when the rule actually uses it
          let rawTitle = "";
          if (match.rule.replacement.includes("%title%")) {
            rawTitle = await this.getPageTitle(tab, pageTitle);
            if (rawTitle === null) {
              log.debug(
                "Tab",
                tab.id,
                "matches rule",
                match.rule.id,
                "but its own title is not known yet; waiting for the page",
              );
              return { title: null, waiting: true };
            }
          }

          const containerName =
            await window.SmartTabContainers.getContainerName(
              tab.cookieStoreId,
            );
          const resolvedTitle = window.SmartTabTemplates.resolve(
            match.rule.replacement,
            {
              rawTitle,
              url: tab.url,
              containerName,
              regexMatches: match.regexMatches,
            },
          );
          state.calculatedTitle = resolvedTitle;
          log.debug(
            "Tab",
            tab.id,
            "uses rule",
            match.rule.id,
            "=>",
            resolvedTitle,
          );
          return { title: resolvedTitle, waiting: false };
        }

        // Tier 4: No rule matched, keep original
        state.calculatedTitle = null;
        log.debug("Tab", tab.id, "keeps its own title (nothing matched)");
        return nothing;
      } catch (err) {
        log.error("Could not work out the title for tab", tab.id, err);
        return nothing;
      }
    }

    /**
     * The title a tab should show, or null to leave it alone.
     * See resolve() for the details.
     */
    async resolveTabTitle(tab, options) {
      return (await this.resolve(tab, options)).title;
    }

    async applyTitleToTab(tabId, title) {
      if (!title) return;
      try {
        await browser.tabs.sendMessage(tabId, {
          action: "ENFORCE_TITLE",
          payload: { title },
        });
      } catch (err) {
        // Expected while a tab is still loading, or on a restricted page
        log.debug("Tab", tabId, "cannot be reached yet:", err);
      }
    }

    /**
     * Lets a tab go back to the page's own title.
     */
    async releaseTitle(tabId) {
      try {
        await browser.tabs.sendMessage(tabId, { action: "CLEAR_TITLE" });
      } catch (err) {
        // Expected while a tab is still loading, or on a restricted page
        log.debug("Tab", tabId, "cannot be reached to restore its title:", err);
      }
    }

    /**
     * Saves (or, with a blank title, removes) the manual name of a page and
     * updates the tab that shows it.
     * @throws {Error} When the name could not be saved.
     */
    async setManualTabName(tabId, url, customTitle) {
      const title =
        typeof customTitle === "string" && customTitle.trim()
          ? customTitle.trim()
          : null;
      const state = this.getTabState(tabId);
      state.manualName = title;

      const saved = await window.SmartTabStorage.setManualName(url, title);
      if (!saved) {
        throw new Error("The tab name could not be saved");
      }

      if (title) {
        log.debug("Tab", tabId, "renamed by hand:", title);
        await this.applyTitleToTab(tabId, title);
        return;
      }

      // Cleared: fall back to a bookmark name or rule, or the page's own title
      log.debug("Manual name cleared for tab", tabId);
      let tab = { id: tabId, url };
      try {
        // The full tab is needed for rules that are limited to a container
        tab = await browser.tabs.get(tabId);
      } catch (err) {
        log.debug("Tab", tabId, "could not be looked up:", err);
      }
      const { title: restored } = await this.resolve(tab);
      if (restored) {
        await this.applyTitleToTab(tabId, restored);
      } else {
        await this.releaseTitle(tabId);
      }
    }

    cleanupTab(tabId) {
      this.tabStates.delete(tabId);
    }
  }

  window.SmartTabManager = new TabsManager();
})();
