/**
 * Smart Tab Renamer - Dialog Script
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Popup");

  let currentTabId = null;
  let currentTabUrl = null;

  document.addEventListener("DOMContentLoaded", async () => {
    const urlInput = document.getElementById("currentUrl");
    const titleInput = document.getElementById("customTitleInput");
    const containerBadge = document.getElementById("containerBadge");
    const saveBtn = document.getElementById("saveBtn");
    const clearBtn = document.getElementById("clearBtn");
    const openOptionsLink = document.getElementById("openOptionsLink");
    const errorBox = document.getElementById("dialogError");

    function showError(message) {
      errorBox.textContent = message;
    }

    /**
     * Without a tab to rename, the name field and buttons would do nothing.
     */
    function disableRenaming(message) {
      titleInput.disabled = true;
      saveBtn.disabled = true;
      clearBtn.disabled = true;
      showError(message);
    }

    try {
      const context = await browser.runtime.sendMessage({
        action: "GET_ACTIVE_TAB_CONTEXT",
      });
      if (context && !context.error) {
        currentTabId = context.tabId;
        currentTabUrl = context.url;
        urlInput.value = context.url;
        containerBadge.textContent = context.containerName || "Default";

        // A manual name matches the whole address. Parts after ? or # often
        // change (a sheet id, a search), so say so before the user relies on it.
        if (/[?#]/.test(context.url || "")) {
          document.getElementById("urlPartsHint").hidden = false;
          // Read out with the name field, where the user is typing
          titleInput.setAttribute(
            "aria-describedby",
            "customTitleHint urlPartsHint",
          );
        }

        if (context.manualName) {
          titleInput.value = context.manualName;
        } else {
          titleInput.placeholder = context.title || "Enter custom title...";
        }
        log.debug("Popup opened for tab", currentTabId, currentTabUrl);
      } else {
        log.warn("No tab to rename:", context && context.error);
        disableRenaming("This tab cannot be renamed.");
      }
    } catch (err) {
      log.error("Could not read the current tab:", err);
      disableRenaming("The current tab could not be read. Try again.");
    }

    /**
     * Sends the new name (blank removes it) and closes the popup on success.
     * On failure the popup stays open and says so.
     */
    async function submitName(newTitle) {
      showError("");
      try {
        const response = await browser.runtime.sendMessage({
          action: "MANUAL_RENAME_SUBMIT",
          payload: {
            tabId: currentTabId,
            url: currentTabUrl,
            newTitle,
          },
        });
        if (!response || response.error) {
          throw new Error((response && response.error) || "No response");
        }
        window.close();
      } catch (err) {
        log.error("The tab name could not be saved:", err);
        showError("The name could not be saved. Try again.");
      }
    }

    saveBtn.addEventListener("click", () => {
      submitName(titleInput.value.trim());
    });

    clearBtn.addEventListener("click", () => {
      submitName("");
    });

    titleInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        saveBtn.click();
      } else if (e.key === "Escape") {
        window.close();
      }
    });

    openOptionsLink.addEventListener("click", async (e) => {
      e.preventDefault();
      try {
        await browser.runtime.openOptionsPage();
        window.close();
      } catch (err) {
        log.error("Could not open the settings page:", err);
        showError("The settings page could not be opened.");
      }
    });
  });
})();
