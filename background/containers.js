/**
 * Smart Tab Renamer - Containers Bridge
 * Safely accesses and maps Firefox Multi-Account Containers (contextualIdentities).
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Containers");

  class ContainersBridge {
    constructor() {
      this.cache = new Map();
      this.hasPermission = Boolean(browser.contextualIdentities);
      if (this.hasPermission) {
        this.bindEvents();
        this.refreshCache();
      } else {
        log.debug("Containers are not available in this browser");
      }
    }

    bindEvents() {
      if (!browser.contextualIdentities) return;
      browser.contextualIdentities.onCreated?.addListener(() =>
        this.refreshCache(),
      );
      browser.contextualIdentities.onRemoved?.addListener(() =>
        this.refreshCache(),
      );
      browser.contextualIdentities.onUpdated?.addListener(() =>
        this.refreshCache(),
      );
    }

    async refreshCache() {
      if (!browser.contextualIdentities) return;
      try {
        const identities = await browser.contextualIdentities.query({});
        this.cache.clear();
        identities.forEach((id) => {
          this.cache.set(id.cookieStoreId, id.name);
        });
        log.debug("Container list refreshed:", this.cache.size, "container(s)");
      } catch (err) {
        // Happens when containers are switched off; names fall back to "Default"
        log.warn("Could not read the container list:", err);
      }
    }

    async getContainerName(cookieStoreId) {
      if (!cookieStoreId || cookieStoreId === "firefox-default") {
        return "Default";
      }
      if (this.cache.has(cookieStoreId)) {
        return this.cache.get(cookieStoreId);
      }
      if (browser.contextualIdentities) {
        try {
          const identity =
            await browser.contextualIdentities.get(cookieStoreId);
          if (identity) {
            this.cache.set(cookieStoreId, identity.name);
            return identity.name;
          }
        } catch (err) {
          // Non-existent or default container (also private windows)
          log.debug("No container found for", cookieStoreId, err);
        }
      }
      return "Default";
    }

    async getAllContainers() {
      if (!browser.contextualIdentities) {
        return [
          { id: "any", name: "Any Container" },
          { id: "firefox-default", name: "Default" },
        ];
      }
      try {
        const identities = await browser.contextualIdentities.query({});
        const list = identities.map((i) => ({
          id: i.cookieStoreId,
          name: i.name,
          color: i.color,
        }));
        return [
          { id: "any", name: "Any Container" },
          { id: "firefox-default", name: "Default" },
          ...list,
        ];
      } catch (err) {
        log.warn("Could not list containers:", err);
        return [{ id: "any", name: "Any Container" }];
      }
    }
  }

  window.SmartTabContainers = new ContainersBridge();
})();
