/**
 * Smart Tab Renamer - Tab Groups Service
 * Moves a tab into the tab group named on its matching rule (opt-in preference).
 *
 * Groups are identified by title within the tab's window. Group ids are not
 * stable across browser restarts, so rules never store them.
 */
(() => {
  "use strict";

  class TabGroupsService {
    constructor() {
      // Pending work per "windowId|groupTitle", so that several tabs loading at
      // once join one group instead of each creating its own.
      this.queues = new Map();
    }

    isSupported() {
      return Boolean(
        browser.tabGroups && typeof browser.tabs.group === "function",
      );
    }

    /**
     * Moves the tab into its rule's group, when grouping is enabled and the
     * highest-priority matching rule names a group. Never throws.
     * @param {Object} tab A tabs.Tab object.
     */
    async applyRuleGroupToTab(tab) {
      try {
        if (!this.isSupported() || !tab || typeof tab.id !== "number") return;

        const prefs = await window.SmartTabStorage.getPreferences();
        if (!prefs.autoGroupTabs) return;

        await window.SmartTabRulesEngine.ready;
        const match = window.SmartTabRulesEngine.findMatchingRule(
          tab.url,
          tab.cookieStoreId,
        );
        const group = match && match.rule.group;
        const title =
          group && typeof group.title === "string" ? group.title.trim() : "";
        if (!title) return;

        await this.enqueue(`${tab.windowId}|${title}`, () =>
          this.moveTabIntoGroup(tab.id, { title, color: group.color }),
        );
      } catch (err) {
        console.warn("[SmartTabRenamer:TabGroups] Could not group tab:", err);
      }
    }

    async applyRuleGroupToTabs(tabs) {
      for (const tab of tabs) {
        await this.applyRuleGroupToTab(tab);
      }
    }

    /**
     * Joins the group with this title in the tab's window, or creates it.
     */
    async moveTabIntoGroup(tabId, group) {
      let tab;
      try {
        tab = await browser.tabs.get(tabId);
      } catch {
        return; // Tab was closed in the meantime
      }

      // Grouping a pinned tab would unpin it; leave pinned tabs alone
      if (tab.pinned) return;

      const groups = await browser.tabGroups.query({ windowId: tab.windowId });
      const existing = groups.find(
        (g) => (g.title || "").trim() === group.title,
      );

      if (existing) {
        if (tab.groupId === existing.id) return;
        await browser.tabs.group({ groupId: existing.id, tabIds: [tab.id] });
        return;
      }

      const newGroupId = await browser.tabs.group({
        tabIds: [tab.id],
        createProperties: { windowId: tab.windowId },
      });
      const props = { title: group.title };
      if (window.SmartTabValidators.tabGroupColors.includes(group.color)) {
        props.color = group.color;
      }
      await browser.tabGroups.update(newGroupId, props);
    }

    /**
     * Runs tasks that share a key one after another.
     */
    enqueue(key, task) {
      const previous = this.queues.get(key) || Promise.resolve();
      const next = previous.catch(() => {}).then(task);
      this.queues.set(key, next);

      const cleanup = () => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      };
      next.then(cleanup, cleanup);
      return next;
    }
  }

  window.SmartTabGroups = new TabGroupsService();
})();
