/**
 * Smart Tab Renamer - Background Controller (MV3)
 * Orchestrates menus, browser events, tab lifecycle, and message passing.
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Background");

  // Last line of defence: nothing that goes wrong here should pass unseen
  window.addEventListener("unhandledrejection", (event) => {
    log.error("Unhandled promise rejection:", event.reason);
  });
  window.addEventListener("error", (event) => {
    log.error("Uncaught error:", event.error || event.message);
  });

  function initializeExtension() {
    log.info("Background page starting");
    setupContextMenus();
    setupEventListeners();

    // Forget manual names of pages not visited for the configured time.
    // Runs each time the background page starts; it only writes on a change.
    window.SmartTabStorage.cleanStaleManualNames().catch((err) =>
      log.warn("Clean-up of old manual tab names failed:", err),
    );
  }

  function setupContextMenus() {
    browser.menus
      .removeAll()
      .then(() => {
        browser.menus.create({
          id: "smarttab-rename-tab",
          title: "Rename Tab...",
          contexts: ["tab", "page"],
        });

        browser.menus.create({
          id: "smarttab-clear-rename",
          title: "Clear Custom Name",
          contexts: ["tab", "page"],
        });

        browser.menus.create({
          id: "smarttab-copy-rule",
          title: "Copy Rule From Current Tab...",
          contexts: ["tab", "page"],
        });
        log.debug("Context menu entries created");
      })
      .catch((err) => log.error("Could not create the context menu:", err));
  }

  /**
   * Opens the settings page with the rule form filled in from a tab.
   */
  async function openRuleFormForTab(tab) {
    let domain = "";
    try {
      domain = new URL(tab.url).hostname;
    } catch (err) {
      log.debug("Tab address is not a web address:", tab.url);
    }

    // Pages such as about:config have no website to make a rule for
    if (!domain) {
      log.warn("No website found for this tab; opening settings without it");
      return browser.runtime.openOptionsPage();
    }

    // tab.title may already be a renamed title; prefer what the page set itself
    const pageInfo = await window.SmartTabManager.fetchPageTitle(tab.id);
    const prefill = encodeURIComponent(
      JSON.stringify({
        pattern: domain,
        type: "domain",
        replacement: (pageInfo && pageInfo.title) || tab.title || domain,
      }),
    );
    return browser.tabs.create({
      url: browser.runtime.getURL(
        `options/settings.html?quickPrefill=${prefill}`,
      ),
    });
  }

  function setupEventListeners() {
    // Context Menu Handler
    browser.menus.onClicked.addListener(async (info, tab) => {
      if (!tab || !tab.id) return;
      log.debug("Menu entry chosen:", info.menuItemId, "on tab", tab.id);

      try {
        switch (info.menuItemId) {
          case "smarttab-rename-tab": {
            if (browser.action.openPopup) {
              try {
                await browser.action.openPopup();
              } catch (err) {
                log.warn(
                  "Could not open the rename popup; asking in the page instead:",
                  err,
                );
                openDirectRenamePrompt(tab);
              }
            } else {
              openDirectRenamePrompt(tab);
            }
            break;
          }

          case "smarttab-clear-rename": {
            await window.SmartTabManager.setManualTabName(
              tab.id,
              tab.url,
              null,
            );
            break;
          }

          case "smarttab-copy-rule": {
            await openRuleFormForTab(tab);
            break;
          }

          default:
            log.warn("Unknown menu entry:", info.menuItemId);
        }
      } catch (err) {
        log.error(`Menu action "${info.menuItemId}" failed:`, err);
      }
    });

    // Tab Event Handlers
    // Only navigation is handled here. Title changes are deliberately not:
    // a title-change event may carry a title this extension set itself, and
    // treating that as the page's own title is how a rule's text ends up
    // repeated ("GH - GH - Repo"). The page's content script reports the
    // page's own title instead (see TAB_TITLE_MUTATED below).
    const onTabUpdated = async (tabId, changeInfo, tab) => {
      if (!changeInfo.url && changeInfo.status !== "loading") return;
      try {
        // Tab grouping runs on navigation only, so a tab the user drags out of
        // its group stays out until it loads a page again.
        window.SmartTabGroups.applyRuleGroupToTab(tab);

        log.debug(
          "Tab",
          tabId,
          "navigated:",
          Object.keys(changeInfo).join(", "),
          tab.url,
        );
        const { title } = await window.SmartTabManager.resolve(tab);
        if (title) {
          await window.SmartTabManager.applyTitleToTab(tabId, title);
        }
      } catch (err) {
        log.error("Could not update the title of tab", tabId, err);
      }
    };
    try {
      // Skips waking the background page for changes it does not act on
      browser.tabs.onUpdated.addListener(onTabUpdated, {
        properties: ["status", "url"],
      });
    } catch (err) {
      log.debug("Filtered tab updates are not available:", err);
      browser.tabs.onUpdated.addListener(onTabUpdated);
    }

    browser.tabs.onRemoved.addListener((tabId) => {
      window.SmartTabManager.cleanupTab(tabId);
    });

    // Content Script Message Dispatcher
    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || !message.action) return false;

      (async () => {
        const payload = message.payload || {};
        log.debug(
          "Message received:",
          message.action,
          sender.tab ? `from tab ${sender.tab.id}` : "from an extension page",
        );

        try {
          switch (message.action) {
            case "TAB_TITLE_MUTATED": {
              if (!sender.tab) {
                // Answer anyway, so the sender is not left waiting
                sendResponse({ enforcedTitle: null });
                break;
              }
              // The content script only ever reports the page's own title,
              // never one it was told to show, so it can be used as it is.
              const reported =
                typeof payload.newTitle === "string" ? payload.newTitle : "";
              const { title: enforcedTitle } =
                await window.SmartTabManager.resolve(sender.tab, {
                  pageTitle: reported,
                });
              sendResponse({
                enforcedTitle:
                  typeof enforcedTitle === "string" && enforcedTitle
                    ? enforcedTitle
                    : null,
              });
              break;
            }

            case "GET_ACTIVE_TAB_CONTEXT": {
              const [activeTab] = await browser.tabs.query({
                active: true,
                currentWindow: true,
              });
              if (!activeTab) {
                log.warn("The popup asked for the active tab, but none exists");
                sendResponse({ error: "No active tab" });
                return;
              }
              const manualName = await window.SmartTabStorage.getManualName(
                activeTab.url,
              );
              const containerName =
                await window.SmartTabContainers.getContainerName(
                  activeTab.cookieStoreId,
                );
              sendResponse({
                tabId: activeTab.id,
                url: activeTab.url,
                title: activeTab.title,
                manualName,
                containerName,
              });
              break;
            }

            case "MANUAL_RENAME_SUBMIT": {
              const { url, newTitle } = payload;
              // The in-page prompt cannot know its tab id; the sender does
              const tabId =
                typeof payload.tabId === "number"
                  ? payload.tabId
                  : sender.tab && sender.tab.id;
              if (!url || typeof tabId !== "number") {
                throw new Error("A rename needs a tab and a page address");
              }
              await window.SmartTabManager.setManualTabName(
                tabId,
                url,
                newTitle,
              );
              sendResponse({ success: true });
              break;
            }

            // Sent by the settings page to add, change or remove a manual
            // name. The page is identified by its address, not by a tab.
            //   previousUrl  the name is being moved from this address
            //   index        where a new name goes in the list
            case "SET_MANUAL_NAME_FOR_URL": {
              const { url, newTitle, previousUrl, index } = payload;
              if (!url) throw new Error("A page address is required");
              const title =
                typeof newTitle === "string" && newTitle.trim()
                  ? newTitle.trim()
                  : null;
              const moved = Boolean(
                title && previousUrl && previousUrl !== url,
              );
              const saved = title
                ? await window.SmartTabStorage.putManualName(url, title, {
                    replaceUrl: moved ? previousUrl : null,
                    index,
                  })
                : await window.SmartTabStorage.setManualName(url, null);
              if (!saved) throw new Error("The tab name could not be saved");

              // Open tabs showing that page keep their own copy of the name
              const openTabs = await browser.tabs.query({});
              let updated = 0;
              for (const t of openTabs) {
                const showsNewPage = t.url === url;
                const showsOldPage = moved && t.url === previousUrl;
                if (!showsNewPage && !showsOldPage) continue;
                try {
                  // A tab still on the old address goes back to its own title
                  await window.SmartTabManager.setManualTabName(
                    t.id,
                    t.url,
                    showsNewPage ? title : null,
                  );
                  updated++;
                } catch (err) {
                  // Expected for a tab that is still loading or is restricted
                  log.debug("Could not update open tab", t.id, err);
                }
              }
              log.debug(
                title ? "Manual name saved for" : "Manual name removed for",
                url,
                `(${updated} open tab(s) updated)`,
              );
              sendResponse({ success: true });
              break;
            }

            case "RELOAD_RULES": {
              await window.SmartTabRulesEngine.reloadRules();
              // Apply immediately to all open tabs
              const tabs = await browser.tabs.query({});
              let renamed = 0;
              for (const t of tabs) {
                try {
                  const { title: resolved, waiting } =
                    await window.SmartTabManager.resolve(t);
                  if (resolved) {
                    await window.SmartTabManager.applyTitleToTab(
                      t.id,
                      resolved,
                    );
                    renamed++;
                  } else if (!waiting) {
                    // No name or rule applies any more (for example the rule
                    // was deleted): give the tab its own title back.
                    await window.SmartTabManager.releaseTitle(t.id);
                  }
                } catch (err) {
                  // One bad tab must not stop the others from updating
                  log.warn("Could not re-apply the title of tab", t.id, err);
                }
              }
              await window.SmartTabGroups.applyRuleGroupToTabs(tabs);
              log.info(
                `Rules reloaded: ${window.SmartTabRulesEngine.rules.length} rule(s), ${renamed} of ${tabs.length} open tab(s) renamed`,
              );
              sendResponse({ success: true });
              break;
            }

            default:
              log.warn("Unknown message action:", message.action);
              sendResponse({ unknown: true });
          }
        } catch (err) {
          log.error(`Handling "${message.action}" failed:`, err);
          sendResponse({ error: (err && err.message) || String(err) });
        }
      })();

      return true; // Keep channel open for async response
    });
  }

  function openDirectRenamePrompt(tab) {
    browser.tabs
      .sendMessage(tab.id, { action: "PROMPT_MANUAL_RENAME" })
      .catch((err) => {
        // Fallback: open extension options page if script inaccessible
        log.warn(
          "The page cannot show a rename prompt; opening settings instead:",
          err,
        );
        browser.runtime
          .openOptionsPage()
          .catch((openErr) =>
            log.error("Could not open the settings page:", openErr),
          );
      });
  }

  initializeExtension();
})();
