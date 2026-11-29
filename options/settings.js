/**
 * Smart Tab Renamer - Settings Page Controller
 */
(() => {
  "use strict";

  let rulesList = [];
  let containersList = [];
  let groupsList = []; // Tab groups currently open: [{ title, color }]
  let editingRuleId = null; // Rule loaded into the form for editing, if any
  let autoGroupEnabled = false;
  let lastDeleted = null; // { rule, index } of the most recent delete, for Undo
  let prefsStatusTimer = null;

  const DEFAULT_PRIORITY_BY_TYPE = {
    exact: 10,
    prefix: 20,
    domain: 30,
    subdomain: 40,
    regex: 50,
  };

  // Plain-language wording for each match type
  const TYPE_INFO = {
    domain: {
      label: "Website",
      short: "Website",
      placeholder: "e.g. github.com",
      help: "The site's address, such as github.com.",
    },
    subdomain: {
      label: "Website and subdomains",
      short: "Subdomains",
      placeholder: "e.g. *.company.com",
      help: "Matches company.com and every subdomain, such as jira.company.com.",
    },
    prefix: {
      label: "Address starts with",
      short: "Starts with",
      placeholder: "e.g. https://jira.company.com/browse/",
      help: "A full address beginning with https://. Every page under it matches.",
    },
    exact: {
      label: "Exact page address",
      short: "Exact page",
      placeholder: "e.g. https://mail.google.com/mail/u/0/",
      help: "The full address of one page, beginning with https://.",
    },
    regex: {
      label: "Regular expression",
      short: "Regular expression",
      placeholder: "e.g. ^https://jira\\.company\\.com/browse/PROJ-(\\d+)",
      help: "Tested against the full page address. Use $1 to $9 in the tab title for captured groups.",
    },
  };

  const tabGroupsSupported = Boolean(browser.tabGroups);
  const $ = (id) => document.getElementById(id);

  document.addEventListener("DOMContentLoaded", async () => {
    await initContainers();
    await refreshTabGroups();
    await loadSettingsAndRules();
    bindFormEvents();
    bindTableEvents();
    bindFilterEvents();
    bindAdminEvents();
    checkQueryPrefills();
  });

  /**
   * Helper to populate <select> options safely without innerHTML
   */
  function populateSelect(selectElement, options, includeAllOption = false) {
    selectElement.replaceChildren();

    if (includeAllOption) {
      const optAll = document.createElement("option");
      optAll.value = "all";
      optAll.textContent = "All Containers";
      selectElement.appendChild(optAll);
    }

    options.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.name;
      selectElement.appendChild(opt);
    });
  }

  async function initContainers() {
    if (browser.contextualIdentities) {
      try {
        const identities = await browser.contextualIdentities.query({});
        containersList = identities.map((i) => ({
          id: i.cookieStoreId,
          name: i.name,
        }));
      } catch (err) {
        console.warn("[SmartTabRenamer] Could not load containers:", err);
        containersList = [];
      }
    }

    const standardOptions = [
      { id: "any", name: "Any Container" },
      { id: "firefox-default", name: "Default (No Container)" },
      ...containersList,
    ];

    // DOM-safe population without innerHTML
    populateSelect($("ruleContainer"), standardOptions, false);
    populateSelect($("filterContainerSelect"), standardOptions, true);
  }

  /**
   * Loads the tab groups that are open right now, to suggest in the rule form.
   * Rules store the group title, because group ids change between sessions.
   */
  async function refreshTabGroups() {
    groupsList = [];
    if (tabGroupsSupported) {
      try {
        const groups = await browser.tabGroups.query({});
        const seen = new Set();
        groups.forEach((g) => {
          const title = (g.title || "").trim();
          if (!title || seen.has(title)) return;
          seen.add(title);
          groupsList.push({ title, color: g.color });
        });
      } catch (err) {
        console.warn("[SmartTabRenamer] Could not load tab groups:", err);
      }
    }

    const datalist = $("ruleGroupList");
    datalist.replaceChildren();
    groupsList.forEach((g) => {
      const opt = document.createElement("option");
      opt.value = g.title;
      datalist.appendChild(opt);
    });
  }

  /**
   * Shows the Tab Group fields only when grouping is available and turned on.
   * Otherwise a short note explains how to turn it on.
   */
  function updateGroupFieldState() {
    const usable = tabGroupsSupported && autoGroupEnabled;
    $("groupFields").hidden = !usable;
    $("groupOffNote").hidden = usable;
    $("groupEnableLink").hidden = !tabGroupsSupported;
    if (usable) return;

    const existing = $("ruleGroupTitle").value.trim();
    let note;
    if (!tabGroupsSupported) {
      note = "Tab groups are not available in this browser.";
    } else if (existing) {
      note = `Tab grouping is turned off, so this rule's group "${existing}" is not applied. Turn on "Move matching tabs into tab groups" in Preferences to use it.`;
    } else {
      note =
        'Tab grouping is turned off. Turn on "Move matching tabs into tab groups" in Preferences to give rules a tab group.';
    }
    $("groupOffText").textContent = note;
  }

  /**
   * Matches the first field's label, example and help text to the match type.
   */
  function updatePatternField() {
    const info = TYPE_INFO[$("ruleType").value] || TYPE_INFO.domain;
    $("rulePatternLabel").textContent = info.label;
    $("rulePattern").placeholder = info.placeholder;
    $("rulePatternHelp").textContent = info.help;
  }

  function setFieldError(inputId, errorId, message) {
    $(errorId).textContent = message;
    $(inputId).setAttribute("aria-invalid", "true");
  }

  function clearFormErrors() {
    [
      ["rulePattern", "rulePatternError"],
      ["ruleTitle", "ruleTitleError"],
    ].forEach(([inputId, errorId]) => {
      $(errorId).textContent = "";
      $(inputId).removeAttribute("aria-invalid");
    });
  }

  /**
   * Shows a short status message above the rule list. Screen readers announce
   * it. With { undo: true } it offers to restore the rule that was deleted.
   */
  function showNotice(message, { undo = false } = {}) {
    if (!undo) lastDeleted = null;
    $("rulesUndoBtn").hidden = !undo;
    const text = $("rulesNoticeText");
    // Clear first so that the same message twice in a row is announced again
    text.textContent = "";
    setTimeout(() => {
      text.textContent = message;
    }, 50);
  }

  function flashPrefsStatus(message) {
    const status = $("prefsStatus");
    status.textContent = "";
    clearTimeout(prefsStatusTimer);
    setTimeout(() => {
      status.textContent = message;
    }, 50);
    prefsStatusTimer = setTimeout(() => {
      status.textContent = "";
    }, 4000);
  }

  /**
   * Moves keyboard focus to a control in a rule's row. The table is rebuilt on
   * every change, so focus has to be put back by hand.
   */
  function focusRowControl(ruleId, selector) {
    const row = Array.from($("rulesTableBody").rows).find(
      (tr) => tr.dataset.id === ruleId,
    );
    const control = row && row.querySelector(selector);
    if (control && !control.disabled) {
      control.focus();
      return true;
    }
    return false;
  }

  /**
   * True when a rule uses anything that lives under "More options".
   */
  function ruleUsesMoreOptions(rule) {
    return (
      rule.type !== "domain" ||
      (rule.containerId && rule.containerId !== "any") ||
      Boolean(rule.group?.title) ||
      (rule.priority || 50) !== (DEFAULT_PRIORITY_BY_TYPE[rule.type] || 50)
    );
  }

  /**
   * Returns the rule form to "add" mode with default values.
   */
  function resetRuleForm() {
    editingRuleId = null;
    $("ruleForm").reset();
    $("ruleForm").classList.remove("is-editing");
    clearFormErrors();
    $("ruleFormTitle").textContent = "Add a rule";
    $("saveRuleBtn").textContent = "Add rule";
    $("cancelRuleBtn").hidden = true;
    $("ruleMoreOptions").open = false;
    $("rulePriority").value =
      DEFAULT_PRIORITY_BY_TYPE[$("ruleType").value] || 50;
    updatePatternField();
    updateGroupFieldState();
    updateLiveTester();
  }

  /**
   * Loads an existing rule into the form so it can be changed in place.
   */
  async function startEditRule(id) {
    const rule = rulesList.find((r) => r.id === id);
    if (!rule) return;

    await refreshTabGroups();
    resetRuleForm();
    editingRuleId = id;

    $("ruleType").value = rule.type;
    $("rulePattern").value = rule.pattern || "";
    $("ruleTitle").value = rule.replacement || "";
    $("rulePriority").value =
      rule.priority || DEFAULT_PRIORITY_BY_TYPE[rule.type] || 50;

    // A rule may point at a container that no longer exists; fall back to "any"
    const containerSelect = $("ruleContainer");
    containerSelect.value = rule.containerId || "any";
    if (containerSelect.selectedIndex === -1) containerSelect.value = "any";

    $("ruleGroupTitle").value = rule.group?.title || "";
    if (rule.group?.color) $("ruleGroupColor").value = rule.group.color;

    $("ruleForm").classList.add("is-editing");
    $("ruleFormTitle").textContent = `Edit rule: ${rule.pattern}`;
    $("saveRuleBtn").textContent = "Save changes";
    $("cancelRuleBtn").hidden = false;
    // Only open the extra options when this rule actually uses them
    $("ruleMoreOptions").open = ruleUsesMoreOptions(rule);
    updatePatternField();
    updateGroupFieldState();
    updateLiveTester();
    updateRulesTable();

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    $("ruleForm").scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "nearest",
    });
    $("rulePattern").focus();
  }

  async function loadSettingsAndRules() {
    rulesList = await window.SmartTabStorage.getRules();
    const prefs = await window.SmartTabStorage.getPreferences();

    autoGroupEnabled = Boolean(prefs.autoGroupTabs);
    $("prefAutoGroupTabs").checked = autoGroupEnabled;

    // The rule list may have been replaced (import, reset), so drop any edit
    resetRuleForm();

    $("prefBookmarkNaming").checked = Boolean(prefs.useBookmarkTitle);
    $("prefPersistentEnforcement").checked = Boolean(
      prefs.persistentEnforcement,
    );

    // Set the value of the auto clean days input
    const cleanDaysInput = $("prefAutoCleanDays");
    if (cleanDaysInput) {
      cleanDaysInput.value =
        typeof prefs.autoCleanOldManualsDays === "number"
          ? prefs.autoCleanOldManualsDays
          : 30;
    }

    updateRulesTable();
  }

  function createRowButton(className, text, label) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn-row ${className}`;
    btn.textContent = text;
    btn.setAttribute("aria-label", label);
    btn.title = label;
    return btn;
  }

  function createBadge(text) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = text;
    return badge;
  }

  /**
   * DOM-safe rendering of the Rules Table
   */
  function updateRulesTable() {
    const tbody = $("rulesTableBody");
    const filterType = $("filterTypeSelect").value;
    const filterContainer = $("filterContainerSelect").value;
    const search = $("searchRulesInput").value.toLowerCase().trim();

    const count = rulesList.length;
    $("ruleCountBadge").textContent = `${count} rule${count === 1 ? "" : "s"}`;
    // Search and filters are only useful once there is something to filter
    $("filterToolbar").hidden = count === 0;

    const filtered = rulesList.filter((rule) => {
      if (filterType !== "all" && rule.type !== filterType) return false;
      if (filterContainer !== "all") {
        const targetContainer = rule.containerId || "any";
        if (targetContainer !== filterContainer) return false;
      }
      if (search) {
        const inPattern = (rule.pattern || "").toLowerCase().includes(search);
        const inRepl = (rule.replacement || "").toLowerCase().includes(search);
        const inGroup = (rule.group?.title || "")
          .toLowerCase()
          .includes(search);
        if (!inPattern && !inRepl && !inGroup) return false;
      }
      return true;
    });

    // Clear existing table content safely
    tbody.replaceChildren();

    if (filtered.length === 0) {
      const emptyRow = document.createElement("tr");
      const emptyCell = document.createElement("td");
      emptyCell.colSpan = 6;
      emptyCell.className = "empty-cell";
      emptyCell.textContent =
        count === 0
          ? "No rules yet. Add your first rule above."
          : "No rules match your search or filters.";
      emptyRow.appendChild(emptyCell);
      tbody.appendChild(emptyRow);
      return;
    }

    // Build each row using safe document.createElement / textContent
    filtered.forEach((rule) => {
      const containerObj = containersList.find(
        (c) => c.id === rule.containerId,
      );
      const index = rulesList.indexOf(rule);
      const name = rule.pattern;

      const tr = document.createElement("tr");
      tr.dataset.id = rule.id;
      if (rule.id === editingRuleId) {
        tr.classList.add("row-editing");
        tr.setAttribute("aria-current", "true");
      }

      // 1. Enable Checkbox Cell
      const tdActive = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "rule-enable-toggle";
      checkbox.checked = Boolean(rule.enabled);
      checkbox.setAttribute("aria-label", `Enable rule for ${name}`);
      tdActive.appendChild(checkbox);
      tr.appendChild(tdActive);

      // 2. What the rule matches: match type, then the pattern
      const tdMatch = document.createElement("td");
      const typeLabel = document.createElement("span");
      typeLabel.className = "rule-type";
      typeLabel.textContent = (TYPE_INFO[rule.type] || {}).short || rule.type;
      const codeElem = document.createElement("code");
      codeElem.textContent = rule.pattern;
      // The space keeps the two parts apart when read out or copied
      tdMatch.append(typeLabel, " ", codeElem);
      tr.appendChild(tdMatch);

      // 3. Tab title
      const tdRepl = document.createElement("td");
      tdRepl.className = "rule-title-cell";
      tdRepl.textContent = rule.replacement;
      tr.appendChild(tdRepl);

      // 4. Options in use: container and tab group
      const tdOptions = document.createElement("td");
      const chips = document.createElement("div");
      chips.className = "chip-list";
      if (rule.containerId && rule.containerId !== "any") {
        chips.appendChild(
          createBadge(
            `Container: ${containerObj ? containerObj.name : "Default"}`,
          ),
        );
      }
      if (rule.group?.title) {
        chips.appendChild(createBadge(`Group: ${rule.group.title}`));
      }
      if (chips.childElementCount === 0) {
        const dash = document.createElement("span");
        dash.setAttribute("aria-hidden", "true");
        dash.textContent = "—";
        const none = document.createElement("span");
        none.className = "visually-hidden";
        none.textContent = "None";
        chips.append(dash, none);
      }
      tdOptions.appendChild(chips);
      tr.appendChild(tdOptions);

      // 5. Priority Cell
      const tdPriority = document.createElement("td");
      tdPriority.textContent = String(rule.priority || 50);
      tr.appendChild(tdPriority);

      // 6. Action Buttons Cell
      const tdActions = document.createElement("td");
      const actionGroup = document.createElement("div");
      actionGroup.className = "action-buttons";

      const btnUp = createRowButton("btn-up", "↑", `Move rule for ${name} up`);
      btnUp.disabled = index === 0;
      const btnDown = createRowButton(
        "btn-down",
        "↓",
        `Move rule for ${name} down`,
      );
      btnDown.disabled = index === rulesList.length - 1;

      actionGroup.append(
        createRowButton("btn-edit", "Edit", `Edit rule for ${name}`),
        createRowButton("btn-dup", "Duplicate", `Duplicate rule for ${name}`),
        btnUp,
        btnDown,
        createRowButton("btn-del", "Delete", `Delete rule for ${name}`),
      );
      tdActions.appendChild(actionGroup);
      tr.appendChild(tdActions);

      tbody.appendChild(tr);
    });
  }

  /**
   * One delegated listener for the whole table; rows are rebuilt often.
   */
  function bindTableEvents() {
    const tbody = $("rulesTableBody");

    tbody.addEventListener("change", async (e) => {
      if (!e.target.classList.contains("rule-enable-toggle")) return;
      const id = e.target.closest("tr").dataset.id;
      const rule = rulesList.find((r) => r.id === id);
      if (rule) {
        rule.enabled = e.target.checked;
        await persistAndSync();
      }
    });

    tbody.addEventListener("click", async (e) => {
      const btn = e.target.closest("button");
      const row = btn && btn.closest("tr");
      if (!row || !row.dataset.id) return;
      const id = row.dataset.id;
      const idx = rulesList.findIndex((r) => r.id === id);
      if (idx < 0) return;
      const rule = rulesList[idx];

      if (btn.classList.contains("btn-edit")) {
        await startEditRule(id);
      } else if (btn.classList.contains("btn-del")) {
        // Remember where focus should land once this row is gone
        const neighbour = row.nextElementSibling || row.previousElementSibling;
        const neighbourId = neighbour ? neighbour.dataset.id : null;

        if (id === editingRuleId) resetRuleForm();
        rulesList.splice(idx, 1);
        lastDeleted = { rule, index: idx };
        await persistAndSync();
        updateRulesTable();
        showNotice(`Deleted the rule for ${rule.pattern}.`, { undo: true });
        if (!neighbourId || !focusRowControl(neighbourId, ".btn-del")) {
          $("rulePattern").focus();
        }
      } else if (btn.classList.contains("btn-dup")) {
        const clone = structuredClone(rule);
        clone.id = "rule-" + Date.now();
        clone.replacement += " (Copy)";
        rulesList.splice(idx + 1, 0, clone);
        await persistAndSync();
        updateRulesTable();
        showNotice(`Duplicated the rule for ${rule.pattern}.`);
        focusRowControl(clone.id, ".btn-edit");
      } else if (btn.classList.contains("btn-up") && idx > 0) {
        [rulesList[idx - 1], rulesList[idx]] = [
          rulesList[idx],
          rulesList[idx - 1],
        ];
        await persistAndSync();
        updateRulesTable();
        showNotice(`Moved the rule for ${rule.pattern} up.`);
        if (!focusRowControl(id, ".btn-up")) focusRowControl(id, ".btn-down");
      } else if (
        btn.classList.contains("btn-down") &&
        idx < rulesList.length - 1
      ) {
        [rulesList[idx + 1], rulesList[idx]] = [
          rulesList[idx],
          rulesList[idx + 1],
        ];
        await persistAndSync();
        updateRulesTable();
        showNotice(`Moved the rule for ${rule.pattern} down.`);
        if (!focusRowControl(id, ".btn-down")) focusRowControl(id, ".btn-up");
      }
    });

    $("rulesUndoBtn").addEventListener("click", async () => {
      if (!lastDeleted) return;
      const { rule, index } = lastDeleted;
      rulesList.splice(Math.min(index, rulesList.length), 0, rule);
      await persistAndSync();
      updateRulesTable();
      showNotice(`Restored the rule for ${rule.pattern}.`);
      if (!focusRowControl(rule.id, ".btn-edit")) $("rulePattern").focus();
    });
  }

  /**
   * Live preview of the tab title for a sample page.
   */
  function updateLiveTester() {
    const liveOutput = $("testLiveOutput");
    const pattern = $("rulePattern").value;
    const repl = $("ruleTitle").value;
    const url = $("testInputUrl").value;
    const rawTitle = $("testInputTitle").value;
    const type = $("ruleType").value;

    if (!url) {
      liveOutput.textContent = "Enter a sample page address to see the result.";
      return;
    }
    if (!pattern || !repl) {
      liveOutput.textContent = "Fill in the rule above first.";
      return;
    }

    let regexMatches = [];
    if (type === "regex") {
      try {
        const re = new RegExp(pattern);
        const m = re.exec(url) || (rawTitle ? re.exec(rawTitle) : null);
        if (m) regexMatches = Array.from(m);
      } catch {
        liveOutput.textContent = "The regular expression is not valid.";
        return;
      }
    }

    const result = window.SmartTabTemplates.resolve(repl, {
      rawTitle,
      url,
      containerName: "Work",
      regexMatches,
    });

    liveOutput.textContent = result || "(No Match)";
  }

  function bindFormEvents() {
    const ruleForm = $("ruleForm");

    // Each match type has its own wording and default priority
    $("ruleType").addEventListener("change", (e) => {
      $("rulePriority").value = DEFAULT_PRIORITY_BY_TYPE[e.target.value] || 50;
      updatePatternField();
      updateLiveTester();
    });

    // Picking a group that is open now also picks up its color
    $("ruleGroupTitle").addEventListener("input", (e) => {
      const known = groupsList.find((g) => g.title === e.target.value.trim());
      if (known?.color) $("ruleGroupColor").value = known.color;
    });

    // Opening the extra options refreshes the list of open tab groups
    $("ruleMoreOptions").addEventListener("toggle", (e) => {
      if (e.target.open) refreshTabGroups();
    });

    // Placeholder buttons insert their token where the cursor is
    ruleForm.querySelectorAll(".token-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = $("ruleTitle");
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? start;
        input.setRangeText(btn.dataset.token, start, end, "end");
        input.focus();
        updateLiveTester();
      });
    });

    $("groupEnableLink").addEventListener("click", () => {
      const toggle = $("prefAutoGroupTabs");
      toggle.scrollIntoView({ block: "center" });
      toggle.focus();
    });

    $("cancelRuleBtn").addEventListener("click", () => {
      const id = editingRuleId;
      resetRuleForm();
      updateRulesTable();
      if (!id || !focusRowControl(id, ".btn-edit")) $("rulePattern").focus();
    });

    // Adds a rule, or updates the one being edited
    ruleForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      clearFormErrors();

      const type = $("ruleType").value;
      let pattern = $("rulePattern").value.trim();
      // For a plain website, accept a pasted address and keep only the site
      if (type === "domain") {
        pattern = pattern.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      }
      const replacement = $("ruleTitle").value.trim();
      const containerId = $("ruleContainer").value;

      if (!pattern) {
        setFieldError(
          "rulePattern",
          "rulePatternError",
          `Enter the ${TYPE_INFO[type].label.toLowerCase()} this rule is for.`,
        );
      }
      if (!replacement) {
        setFieldError(
          "ruleTitle",
          "ruleTitleError",
          "Enter the title the tab should show.",
        );
      }
      if (!pattern || !replacement) {
        (pattern ? $("ruleTitle") : $("rulePattern")).focus();
        return;
      }

      let priority = parseInt($("rulePriority").value, 10);
      if (isNaN(priority) || priority < 1) {
        priority = DEFAULT_PRIORITY_BY_TYPE[type] || 50;
      }
      priority = Math.min(priority, 999);

      const groupTitle = $("ruleGroupTitle").value.trim();
      const group = groupTitle
        ? { title: groupTitle, color: $("ruleGroupColor").value }
        : null;

      const editIdx = editingRuleId
        ? rulesList.findIndex((r) => r.id === editingRuleId)
        : -1;
      const existing = editIdx >= 0 ? rulesList[editIdx] : null;

      // An edited rule keeps its id, enabled state, creation date and position
      const rule = existing
        ? { ...existing, updatedAt: Date.now() }
        : { id: "rule-" + Date.now(), enabled: true, createdAt: Date.now() };
      Object.assign(rule, {
        type,
        pattern,
        replacement,
        containerId,
        priority,
      });
      if (group) {
        rule.group = group;
      } else {
        delete rule.group;
      }

      const val = window.SmartTabValidators.validateRule(rule);
      if (!val.isValid) {
        setFieldError("rulePattern", "rulePatternError", val.errors.join(" "));
        $("rulePattern").focus();
        return;
      }

      if (existing) {
        rulesList[editIdx] = rule;
      } else {
        rulesList.unshift(rule);
      }
      await persistAndSync();
      resetRuleForm();
      updateRulesTable();

      if (existing) {
        showNotice(`Saved the rule for ${rule.pattern}.`);
        if (!focusRowControl(rule.id, ".btn-edit")) $("rulePattern").focus();
      } else {
        showNotice(`Added a rule for ${rule.pattern}.`);
        $("rulePattern").focus();
      }
    });

    ["rulePattern", "ruleTitle", "testInputUrl", "testInputTitle"].forEach(
      (id) => {
        $(id).addEventListener("input", updateLiveTester);
      },
    );
  }

  function bindFilterEvents() {
    ["searchRulesInput", "filterTypeSelect", "filterContainerSelect"].forEach(
      (id) => {
        $(id).addEventListener("input", updateRulesTable);
      },
    );
  }

  function bindAdminEvents() {
    $("prefBookmarkNaming").addEventListener("change", async (e) => {
      await window.SmartTabStorage.setPreferences({
        useBookmarkTitle: e.target.checked,
      });
      await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
      flashPrefsStatus("Saved.");
    });

    $("prefPersistentEnforcement").addEventListener("change", async (e) => {
      await window.SmartTabStorage.setPreferences({
        persistentEnforcement: e.target.checked,
      });
      await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
      flashPrefsStatus("Saved.");
    });

    // Opt-in: move tabs into the tab group named on their matching rule
    $("prefAutoGroupTabs").addEventListener("change", async (e) => {
      autoGroupEnabled = e.target.checked;
      await window.SmartTabStorage.setPreferences({
        autoGroupTabs: autoGroupEnabled,
      });
      updateGroupFieldState();
      // Applies the rules' groups to the tabs that are already open
      await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
      flashPrefsStatus("Saved.");
    });

    // Save auto clean days on input change
    const cleanDaysInput = $("prefAutoCleanDays");
    if (cleanDaysInput) {
      cleanDaysInput.addEventListener("change", async (e) => {
        let days = parseInt(e.target.value, 10);
        if (isNaN(days) || days < 0) {
          days = 0;
          e.target.value = 0;
        } else if (days > 365) {
          days = 365;
          e.target.value = 365;
        }
        await window.SmartTabStorage.setPreferences({
          autoCleanOldManualsDays: days,
        });
        // Trigger cleanup immediately
        await window.SmartTabStorage.cleanStaleManualNames();
        flashPrefsStatus("Saved.");
      });
    }

    $("exportBtn").addEventListener("click", async () => {
      await window.SmartTabExporter.generateExport();
    });

    const fileInput = $("importFileInput");
    $("importBtn").addEventListener("click", () => {
      fileInput.click();
    });

    fileInput.addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (evt) => {
        const result = await window.SmartTabImporter.importFromJsonString(
          evt.target.result,
        );
        if (result.success) {
          alert(`Import successful! ${result.count} rules loaded.`);
          await loadSettingsAndRules();
        } else {
          alert("Import failed:\n" + result.error);
        }
        fileInput.value = "";
      };
      reader.readAsText(file);
    });

    $("resetBtn").addEventListener("click", async () => {
      if (
        confirm(
          "Are you sure you want to reset all rules and settings to factory defaults?",
        )
      ) {
        await window.SmartTabStorage.saveAll({
          rules: [],
          manualNames: {},
          preferences: {},
        });
        await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
        await loadSettingsAndRules();
        showNotice("All rules and settings were reset.");
      }
    });
  }

  /**
   * "Copy Rule From Current Tab..." opens this page with the form pre-filled.
   */
  function checkQueryPrefills() {
    const params = new URLSearchParams(window.location.search);
    const prefillRaw = params.get("quickPrefill");
    if (prefillRaw) {
      try {
        const data = JSON.parse(decodeURIComponent(prefillRaw));
        if (data.type && TYPE_INFO[data.type]) {
          $("ruleType").value = data.type;
          $("rulePriority").value = DEFAULT_PRIORITY_BY_TYPE[data.type] || 50;
          updatePatternField();
          if (data.type !== "domain") $("ruleMoreOptions").open = true;
        }
        if (data.pattern) $("rulePattern").value = data.pattern;
        if (data.replacement) $("ruleTitle").value = data.replacement;
        // The title is the part most likely to need changing
        $("ruleTitle").focus();
        $("ruleTitle").select();
      } catch (err) {
        console.warn("[SmartTabRenamer] Prefill parse error:", err);
      }
    }
  }

  async function persistAndSync() {
    await window.SmartTabStorage.setRules(rulesList);
    await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
  }
})();
