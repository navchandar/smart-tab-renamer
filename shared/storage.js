/**
 * Smart Tab Renamer - Storage Module
 * Manages synchronisation across Firefox storage engines with atomic migrations.
 */
(() => {
  "use strict";

  const STORAGE_SCHEMA_VERSION = 1;

  const DEFAULT_SETTINGS = {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    rules: [
      {
        id: "default-github",
        enabled: true,
        type: "domain",
        pattern: "github.com",
        replacement: "GitHub - %title%",
        containerId: "any",
        priority: 30,
        createdAt: Date.now(),
      },
      {
        id: "default-jira",
        enabled: true,
        type: "subdomain",
        pattern: "*.atlassian.net",
        replacement: "[Jira] %title%",
        containerId: "any",
        priority: 40,
        createdAt: Date.now(),
      },
    ],
    manualNames: {}, // Keyed by tab URL or persistence token: { [url]: customTitle }
    preferences: {
      useBookmarkTitle: true,
      persistentEnforcement: true,
      autoCleanOldManualsDays: 30,
      autoGroupTabs: false, // Opt-in: move tabs into the tab group named on their rule
    },
  };

  // A manual name's "last used" date is refreshed at most this often
  const MANUAL_TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

  const log = window.SmartTabLog.create("Storage");

  class StorageManager {
    constructor() {
      this.isSyncAvailable = Boolean(browser.storage && browser.storage.sync);
      // Page address -> when its manual name was last marked as used
      this.manualTouchedAt = new Map();
    }

    async getBackend() {
      if (this.isSyncAvailable) {
        try {
          // Perform test read to confirm sync quota hasn't failed
          await browser.storage.sync.get("schemaVersion");
          return browser.storage.sync;
        } catch (err) {
          log.warn(
            "Sync storage cannot be reached; using local storage instead:",
            err,
          );
          this.isSyncAvailable = false;
        }
      }
      return browser.storage.local;
    }

    async getAll() {
      try {
        const backend = await this.getBackend();
        const data = await backend.get(null);
        if (!data || Object.keys(data).length === 0 || !data.rules) {
          log.info("No saved settings found; starting with the defaults");
          await this.saveAll(DEFAULT_SETTINGS);
          return structuredClone(DEFAULT_SETTINGS);
        }
        return this.migrateSchema(data);
      } catch (error) {
        log.error(
          "Could not read the saved settings; using the defaults for now:",
          error,
        );
        return structuredClone(DEFAULT_SETTINGS);
      }
    }

    async saveAll(data) {
      try {
        const payload = {
          ...data,
          schemaVersion: STORAGE_SCHEMA_VERSION,
          updatedAt: Date.now(),
        };
        const backend = await this.getBackend();
        await backend.set(payload);
        log.debug("Settings saved:", Object.keys(data).join(", "));
        return true;
      } catch (error) {
        log.error(
          "Saving the settings failed (sync storage may be full); trying local storage:",
          error,
        );
        // Secondary fallback try local directly if sync choked on quota limits
        try {
          await browser.storage.local.set(data);
          log.warn("Settings were saved to local storage only");
          return true;
        } catch (fatal) {
          log.error("The settings could not be saved anywhere:", fatal);
          return false;
        }
      }
    }

    /**
     * Writes only the manual names. A full saveAll() here could write back an
     * out-of-date copy of the rules while the settings page is saving them.
     */
    async saveManualNames(manualNames) {
      try {
        const backend = await this.getBackend();
        await backend.set({ manualNames });
        return true;
      } catch (error) {
        log.error(
          "Saving manual tab names failed (sync storage may be full); trying local storage:",
          error,
        );
        try {
          await browser.storage.local.set({ manualNames });
          log.warn("Manual tab names were saved to local storage only");
          return true;
        } catch (fatal) {
          log.error("Manual tab names could not be saved anywhere:", fatal);
          return false;
        }
      }
    }

    /**
     * Saves the manual name of a page, or removes it when the title is blank.
     */
    async setManualName(url, customTitle) {
      if (!url) return false;
      if (customTitle && customTitle.trim() !== "") {
        return await this.putManualName(url, customTitle);
      }
      const data = await this.getAll();
      const manualNames = data.manualNames || {};
      delete manualNames[url];
      this.manualTouchedAt.delete(url);
      return await this.saveManualNames(manualNames);
    }

    /**
     * Adds or updates a manual name while keeping the order of the list.
     *   replaceUrl  the name stored under this address moves to `url` and
     *               keeps its place (used when a page address is edited)
     *   index       where a new name is inserted; by default at the end
     * A name that already exists for `url` is updated where it is.
     */
    async putManualName(
      url,
      customTitle,
      { replaceUrl = null, index = null } = {},
    ) {
      const title = typeof customTitle === "string" ? customTitle.trim() : "";
      if (!url || !title) return false;

      const data = await this.getAll();
      let entries = Object.entries(data.manualNames || {});
      // Store title and last-accessed timestamp
      const record = { title, updatedAt: Date.now() };

      const moving =
        replaceUrl &&
        replaceUrl !== url &&
        entries.some(([entryUrl]) => entryUrl === replaceUrl);

      if (moving) {
        // The new address takes over the old entry's place
        entries = entries.filter(([entryUrl]) => entryUrl !== url);
        const at = entries.findIndex(([entryUrl]) => entryUrl === replaceUrl);
        entries[at] = [url, record];
        this.manualTouchedAt.delete(replaceUrl);
        log.debug("Manual name moved from", replaceUrl, "to", url);
      } else {
        const existingAt = entries.findIndex(([entryUrl]) => entryUrl === url);
        if (existingAt >= 0) {
          entries[existingAt] = [url, record];
        } else if (
          Number.isInteger(index) &&
          index >= 0 &&
          index < entries.length
        ) {
          entries.splice(index, 0, [url, record]);
        } else {
          entries.push([url, record]);
        }
      }

      this.manualTouchedAt.set(url, Date.now());
      return await this.saveManualNames(Object.fromEntries(entries));
    }

    async getManualName(url) {
      if (!url) return null;
      const data = await this.getAll();
      const entry = data.manualNames?.[url];
      if (!entry) return null;
      // Support both legacy string values and new timestamped objects
      if (typeof entry === "string") {
        return entry;
      }
      return entry.title || null;
    }

    /**
     * Records that a manually named page was visited, so that auto-clean counts
     * from the last visit. Writes at most once a day per page.
     */
    async touchManualName(url) {
      if (!url) return;
      const now = Date.now();
      const lastTouch = this.manualTouchedAt.get(url);
      if (lastTouch && now - lastTouch < MANUAL_TOUCH_INTERVAL_MS) return;

      const data = await this.getAll();
      const manualNames = data.manualNames || {};
      const entry = manualNames[url];
      if (!entry) return;

      const title = typeof entry === "string" ? entry : entry.title;
      const stamp = typeof entry === "object" ? entry.updatedAt : null;
      if (!title) return;
      if (stamp && now - stamp < MANUAL_TOUCH_INTERVAL_MS) {
        this.manualTouchedAt.set(url, stamp);
        return;
      }

      manualNames[url] = { title, updatedAt: now };
      this.manualTouchedAt.set(url, now);
      log.debug("Recorded a visit to manually renamed page", url);
      await this.saveManualNames(manualNames);
    }

    /**
     * Deletes manual names for pages not visited within the configured number
     * of days. Names saved before visits were tracked have no date yet; they
     * are dated now, so their countdown starts from this first clean-up.
     */
    async cleanStaleManualNames() {
      const data = await this.getAll();
      const maxDays = data.preferences?.autoCleanOldManualsDays ?? 30;
      // 0 disables cleanup
      if (maxDays <= 0 || !data.manualNames) {
        log.debug(
          "Clean-up of old manual tab names skipped (off, or none saved)",
        );
        return;
      }
      const now = Date.now();
      const cutoff = now - maxDays * 24 * 60 * 60 * 1000;
      const manualNames = data.manualNames;
      let removed = 0;
      let changed = false;
      for (const [url, entry] of Object.entries(manualNames)) {
        if (typeof entry === "string") {
          manualNames[url] = { title: entry, updatedAt: now };
          changed = true;
          continue;
        }
        const timestamp = entry && entry.updatedAt;
        if (!timestamp) {
          manualNames[url] = { ...entry, updatedAt: now };
          changed = true;
        } else if (timestamp < cutoff) {
          delete manualNames[url];
          this.manualTouchedAt.delete(url);
          removed++;
          changed = true;
        }
      }
      if (changed) {
        if (removed > 0) {
          log.info(
            `Removed ${removed} manual tab name(s) not used for ${maxDays} days`,
          );
        }
        await this.saveManualNames(manualNames);
      }
    }

    async getRules() {
      const data = await this.getAll();
      return Array.isArray(data.rules) ? data.rules : [];
    }

    async setRules(rules) {
      const data = await this.getAll();
      data.rules = rules;
      return await this.saveAll(data);
    }

    async removeManualName(url) {
      return this.setManualName(url, null);
    }

    /**
     * Lists every manually renamed page as { url, title, updatedAt }.
     * Entries may be stored as a plain string or as { title, updatedAt }.
     */
    async getManualNames() {
      const data = await this.getAll();
      return Object.entries(data.manualNames || {})
        .map(([url, entry]) =>
          typeof entry === "string"
            ? { url, title: entry, updatedAt: null }
            : {
                url,
                title: (entry && entry.title) || "",
                updatedAt: (entry && entry.updatedAt) || null,
              },
        )
        .filter((entry) => entry.title);
    }

    async getPreferences() {
      const data = await this.getAll();
      return data.preferences || DEFAULT_SETTINGS.preferences;
    }

    async setPreferences(prefs) {
      const data = await this.getAll();
      data.preferences = { ...data.preferences, ...prefs };
      return await this.saveAll(data);
    }

    migrateSchema(data) {
      if (!data.schemaVersion || data.schemaVersion < STORAGE_SCHEMA_VERSION) {
        log.info(
          "Updating saved settings to format version",
          STORAGE_SCHEMA_VERSION,
        );
        data.schemaVersion = STORAGE_SCHEMA_VERSION;
        data.rules = Array.isArray(data.rules) ? data.rules : [];
        data.manualNames = data.manualNames || {};
        data.preferences = {
          ...DEFAULT_SETTINGS.preferences,
          ...(data.preferences || {}),
        };
      }
      return data;
    }
  }

  window.SmartTabStorage = new StorageManager();
})();
