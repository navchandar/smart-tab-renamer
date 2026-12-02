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

  // Pages renamed one at a time with "Rename Tab...": [{ url, title }]
  let manualNames = [];
  // The row being edited in that list, if any:
  //   { originalUrl }                        an existing name
  //   { originalUrl: null, afterUrl, url, title }   an unsaved copy
  let manualEdit = null;
  let lastRemovedManual = null; // { url, title, index } of the last delete, for Undo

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
      help: "The full address of one page, beginning with https://. Anything after ? or # has to match as well.",
    },
    regex: {
      label: "Regular expression",
      short: "Regular expression",
      placeholder: "e.g. ^https://jira\\.company\\.com/browse/PROJ-(\\d+)",
      help: "Matched against the full page address. Text in (brackets) in the pattern can go in the tab title as $1, $2, and so on up to $9.",
    },
  };

  const tabGroupsSupported = Boolean(browser.tabGroups);
  const $ = (id) => document.getElementById(id);
  const log = window.SmartTabLog.create("Settings");

  // Last line of defence: nothing that goes wrong here should pass unseen
  window.addEventListener("unhandledrejection", (event) => {
    log.error("Unhandled promise rejection:", event.reason);
  });

  /**
   * Shows a problem at the top of the page. Screen readers announce it.
   * An empty message hides the banner again.
   */
  function showPageError(message) {
    const box = $("pageError");
    box.textContent = message;
    box.hidden = !message;
  }

  /**
   * Adds an event listener whose failures are logged and shown to the user,
   * instead of being lost. `what` names the action, e.g. "Saving the rule".
   */
  function on(target, type, what, handler) {
    target.addEventListener(type, async (event) => {
      try {
        await handler(event);
      } catch (err) {
        log.error(`${what} failed:`, err);
        showPageError(
          `${what} did not complete. Reload this page and try again.`,
        );
      }
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      await window.SmartTabLog.ready;
      await initContainers();
      await refreshTabGroups();
      await loadSettingsAndRules();
      bindFormEvents();
      bindTableEvents();
      bindManualEvents();
      bindFilterEvents();
      bindAdminEvents();
      checkQueryPrefills();
      log.debug(
        "Settings page ready:",
        rulesList.length,
        "rule(s),",
        manualNames.length,
        "manually renamed tab(s)",
      );
    } catch (err) {
      log.error("The settings page could not start:", err);
      showPageError(
        "The settings could not be loaded. Reload this page to try again.",
      );
    }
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
        // The rule form still works; it only offers "Any Container"
        log.warn("Could not load the container list:", err);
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
        // Group names can still be typed; only the suggestions are missing
        log.warn("Could not load the open tab groups:", err);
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

  /**
   * Shows a note under the first field when the typed address has parts after
   * ? or #, saying what the rule will and will not match for this match type.
   */
  function updatePatternHint() {
    const type = $("ruleType").value;
    const pattern = $("rulePattern").value.trim();
    let hint = "";

    if (type === "exact" && hasChangeableParts(pattern)) {
      hint =
        'This address has parts after ? or #. The rule applies only while the whole address stays the same. To match whatever comes after, set Match to "Pages whose address starts with…" and leave those parts out.';
    } else if (type === "prefix" && hasChangeableParts(pattern)) {
      hint =
        "This address includes parts after ? or #. Only pages whose address begins with exactly this will match. Leave those parts out to match every page under the address.";
    } else if (type === "domain" && siteOnly(pattern) !== pattern) {
      // A whole address was pasted where only a website is expected
      const site = siteOnly(pattern);
      hint = site
        ? `Only the website, ${site}, is used. Every page on it will match. To match just this page or section, open More options and change Match.`
        : "";
    }

    const box = $("rulePatternHint");
    box.textContent = hint;
    box.hidden = !hint;
  }

  /**
   * The website part of whatever was typed or pasted: no https://, and nothing
   * from the first /, ? or # onwards.
   */
  function siteOnly(value) {
    return value.replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "");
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
   * Once the user has started typing a value, a warning that it was left
   * blank no longer applies.
   */
  function clearFieldErrorOnceTyped(inputId, errorId) {
    if ($(inputId).value.trim() === "") return;
    $(errorId).textContent = "";
    $(inputId).removeAttribute("aria-invalid");
  }

  /**
   * Opens "More options" with a slide-down animation instead of snapping
   * open, since this is triggered by typing rather than a deliberate click.
   */
  function openMoreOptionsSmoothly() {
    const details = $("ruleMoreOptions");
    if (details.open) return;

    const content = $("ruleMoreOptionsContent");
    const reduceMotion =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!content || reduceMotion) {
      details.open = true;
      return;
    }

    details.open = true;
    const target = content.scrollHeight;
    content.style.overflow = "hidden";
    content.style.maxHeight = "0px";
    // Forces layout so the browser animates from 0 instead of the open height
    content.getBoundingClientRect();
    content.style.transition = "max-height 0.25s ease";

    const finish = () => {
      content.style.maxHeight = "";
      content.style.overflow = "";
      content.style.transition = "";
      content.removeEventListener("transitionend", finish);
    };
    content.addEventListener("transitionend", finish);
    requestAnimationFrame(() => {
      content.style.maxHeight = target + "px";
    });
  }

  /**
   * Shows a short status message above the rule list. Screen readers announce
   * it. With { undo: true } it offers to restore the rule that was deleted.
   */
  function showNotice(message, { undo = false } = {}) {
    log.debug(message);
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
      (rule.priority || 50) !== (DEFAULT_PRIORITY_BY_TYPE[rule.type] || 50) ||
      (Array.isArray(rule.titleReplacements) &&
        rule.titleReplacements.length > 0)
    );
  }

  function readTitleReplacementsFromForm() {
    const list = $("titleReplacementsList");
    if (!list) return [];
    const rows = list.querySelectorAll(".title-repl-row");
    const steps = [];
    rows.forEach((row) => {
      const find = row.querySelector(".title-repl-find")?.value ?? "";
      const replace = row.querySelector(".title-repl-replace")?.value ?? "";
      const regex = Boolean(
        row.querySelector(".title-repl-regex-input")?.checked,
      );
      if (!find.trim()) return;
      steps.push({ find: find.trim(), replace, regex });
    });
    return steps;
  }

  function appendTitleReplacementRow(
    entry = { find: "", replace: "", regex: false },
  ) {
    const list = $("titleReplacementsList");
    if (!list) return;

    const row = document.createElement("div");
    row.className = "title-repl-row";

    const findGroup = document.createElement("div");
    findGroup.className = "form-group";
    const findLabel = document.createElement("label");
    findLabel.textContent = "Find";
    const findInput = document.createElement("input");
    findInput.type = "text";
    findInput.className = "title-repl-find";
    findInput.placeholder = "e.g. · GitHub";
    findInput.autocomplete = "off";
    findInput.value = entry.find || "";
    findGroup.append(findLabel, findInput);

    const replaceGroup = document.createElement("div");
    replaceGroup.className = "form-group";
    const replaceLabel = document.createElement("label");
    replaceLabel.textContent = "Replace with";
    const replaceInput = document.createElement("input");
    replaceInput.type = "text";
    replaceInput.className = "title-repl-replace";
    replaceInput.placeholder = "Leave blank to remove";
    replaceInput.autocomplete = "off";
    replaceInput.value = entry.replace ?? "";
    replaceGroup.append(replaceLabel, replaceInput);

    const regexWrap = document.createElement("label");
    regexWrap.className = "title-repl-regex";
    const regexInput = document.createElement("input");
    regexInput.type = "checkbox";
    regexInput.className = "title-repl-regex-input";
    regexInput.checked = Boolean(entry.regex);
    regexWrap.append(
      regexInput,
      document.createTextNode(" Regular expression"),
    );

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-secondary btn-sm title-repl-remove";
    removeBtn.textContent = "Remove";
    removeBtn.setAttribute("aria-label", "Remove this find/replace step");

    row.append(findGroup, replaceGroup, regexWrap, removeBtn);
    list.appendChild(row);
  }

  function renderTitleReplacementsForm(steps) {
    const list = $("titleReplacementsList");
    if (!list) return;
    list.replaceChildren();
    if (Array.isArray(steps) && steps.length > 0) {
      steps.forEach((step) => appendTitleReplacementRow(step));
    }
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
    renderTitleReplacementsForm([]);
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
    renderTitleReplacementsForm(rule.titleReplacements || []);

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
    $("prefDebugLogging").checked =
      window.SmartTabLog.isDebugEnabled() === true;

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

    manualEdit = null;
    await refreshManualNames();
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

    // The list scrolls inside a fixed height, so say how many rules there are
    $("rulesCount").textContent =
      count === 0
        ? ""
        : filtered.length === count
          ? `(${count})`
          : `(${filtered.length} of ${count} shown)`;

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
      if (
        Array.isArray(rule.titleReplacements) &&
        rule.titleReplacements.length > 0
      ) {
        chips.appendChild(
          createBadge(
            `Find/replace: ${rule.titleReplacements.length} step${rule.titleReplacements.length === 1 ? "" : "s"}`,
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

    on(tbody, "change", "Switching the rule on or off", async (e) => {
      if (!e.target.classList.contains("rule-enable-toggle")) return;
      const id = e.target.closest("tr").dataset.id;
      const rule = rulesList.find((r) => r.id === id);
      if (rule) {
        rule.enabled = e.target.checked;
        await persistAndSync();
      }
    });

    on(tbody, "click", "Updating the rule list", async (e) => {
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

    on($("rulesUndoBtn"), "click", "Restoring the rule", async () => {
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
   * Reloads the manually renamed tabs ("Rename Tab...") and redraws their list.
   * These are stored apart from rules: one name per exact page address.
   */
  async function refreshManualNames() {
    manualNames = await window.SmartTabStorage.getManualNames();

    // Drop an edit whose row has gone (removed in another window, or cleaned up)
    if (manualEdit) {
      const anchor = manualEdit.originalUrl || manualEdit.afterUrl;
      if (!manualNames.some((m) => m.url === anchor)) manualEdit = null;
    }
    // The page was named again elsewhere, so Undo would overwrite that name
    if (
      lastRemovedManual &&
      manualNames.some((m) => m.url === lastRemovedManual.url)
    ) {
      lastRemovedManual = null;
      $("manualUndoBtn").hidden = true;
      $("manualNoticeText").textContent = "";
    }
    renderManualNames();
  }

  /**
   * True when a page address has a ?query or #fragment. Those parts often
   * change (a sheet id, a search, a scroll position), and a manual name only
   * applies while the whole address stays the same.
   */
  function hasChangeableParts(url) {
    return /[?#]/.test(url);
  }

  /**
   * Shows or hides the explanation of exact page addresses.
   * With { focus: true } it is opened, scrolled into view and focused, so a
   * keyboard or screen reader user lands on the text they asked for.
   */
  function toggleExactInfo({ open, focus = false } = {}) {
    const note = $("manualExactInfo");
    const button = $("manualExactInfoBtn");
    const show = open === undefined ? note.hidden : open;
    note.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
    if (show && focus) {
      note.scrollIntoView({ block: "nearest" });
      note.focus();
    }
  }

  /**
   * A normal row: address, name, and the Edit / Duplicate / Delete buttons.
   */
  function createManualRow(entry) {
    const tr = document.createElement("tr");
    tr.dataset.url = entry.url;

    const tdUrl = document.createElement("td");
    const code = document.createElement("code");
    code.textContent = entry.url;
    tdUrl.appendChild(code);

    // An address with ?parameters or a #fragment stops matching as soon as
    // they change. The row says so, and its "i" button opens the explanation.
    if (hasChangeableParts(entry.url)) {
      const hint = document.createElement("p");
      hint.className = "row-hint";

      const info = document.createElement("button");
      info.type = "button";
      info.className = "info-btn btn-manual-info";
      info.textContent = "i";
      info.setAttribute("aria-label", "About exact page addresses");
      info.setAttribute("aria-controls", "manualExactInfo");
      info.title = "About exact page addresses";

      const text = document.createElement("span");
      text.textContent =
        "Applies only while the parts after ? or # stay the same.";
      hint.append(info, text);
      tdUrl.appendChild(hint);
    }

    const tdName = document.createElement("td");
    tdName.className = "rule-title-cell";
    tdName.textContent = entry.title;

    const tdActions = document.createElement("td");
    const actions = document.createElement("div");
    actions.className = "action-buttons";
    actions.append(
      createRowButton(
        "btn-manual-edit",
        "Edit",
        `Edit tab name for ${entry.url}`,
      ),
      createRowButton(
        "btn-manual-dup",
        "Duplicate",
        `Duplicate tab name for ${entry.url}`,
      ),
      createRowButton(
        "btn-manual-del btn-del",
        "Delete",
        `Delete tab name for ${entry.url}`,
      ),
    );
    tdActions.appendChild(actions);

    tr.append(tdUrl, tdName, tdActions);
    return tr;
  }

  function createManualInput(className, value, label, errorId) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = `manual-edit-input ${className}`;
    input.value = value;
    input.autocomplete = "off";
    input.setAttribute("aria-label", label);
    input.setAttribute("aria-required", "true");
    input.setAttribute("aria-describedby", errorId);

    const error = document.createElement("p");
    error.className = "field-error";
    error.id = errorId;
    error.setAttribute("role", "alert");
    return [input, error];
  }

  /**
   * The row being edited: both the page address and the tab name are fields.
   * Only one such row exists at a time, so its ids are unique.
   */
  function createManualEditRow(url, title) {
    const tr = document.createElement("tr");
    tr.dataset.edit = "true";
    tr.classList.add("row-editing");
    tr.setAttribute("aria-current", "true");

    const tdUrl = document.createElement("td");
    const [urlInput, urlError] = createManualInput(
      "manual-url-input",
      url,
      "Page address",
      "manualUrlError",
    );
    urlInput.spellcheck = false;
    urlInput.setAttribute("aria-describedby", "manualUrlHint manualUrlError");
    const urlHint = document.createElement("p");
    urlHint.className = "field-hint";
    urlHint.id = "manualUrlHint";
    urlHint.setAttribute("role", "status");
    tdUrl.append(urlInput, urlHint, urlError);
    updateManualUrlHint(urlInput, urlHint);

    const tdName = document.createElement("td");
    const [nameInput, nameError] = createManualInput(
      "manual-name-input",
      title,
      "Tab name",
      "manualNameError",
    );
    tdName.append(nameInput, nameError);

    const tdActions = document.createElement("td");
    const actions = document.createElement("div");
    actions.className = "action-buttons";
    actions.append(
      createRowButton("btn-manual-save", "Save", "Save this tab name"),
      createRowButton("btn-manual-cancel", "Cancel", "Cancel editing"),
    );
    tdActions.appendChild(actions);

    tr.append(tdUrl, tdName, tdActions);
    return tr;
  }

  /**
   * Note under the address being edited, while it has parts after ? or #.
   */
  function updateManualUrlHint(input, box = $("manualUrlHint")) {
    if (!box) return;
    const show = hasChangeableParts(input.value);
    box.textContent = show
      ? "This address has parts after ? or #. The name applies only while the whole address stays the same."
      : "";
    box.hidden = !show;
  }

  function renderManualNames() {
    const tbody = $("manualTableBody");
    tbody.replaceChildren();

    $("manualEmpty").hidden = manualNames.length > 0;
    $("manualTableWrap").hidden = manualNames.length === 0;
    $("manualCount").textContent = manualNames.length
      ? `(${manualNames.length})`
      : "";

    manualNames.forEach((entry) => {
      const editingThis = manualEdit && manualEdit.originalUrl === entry.url;
      tbody.appendChild(
        editingThis
          ? createManualEditRow(entry.url, entry.title)
          : createManualRow(entry),
      );
      // A copy that is not saved yet sits right below the row it came from
      if (
        manualEdit &&
        !manualEdit.originalUrl &&
        manualEdit.afterUrl === entry.url
      ) {
        tbody.appendChild(
          createManualEditRow(manualEdit.url, manualEdit.title),
        );
      }
    });
  }

  function findManualRow(url) {
    return Array.from($("manualTableBody").rows).find(
      (tr) => tr.dataset.url === url,
    );
  }

  function findManualEditRow() {
    return $("manualTableBody").querySelector("tr[data-edit]");
  }

  function focusManualControl(url, selector) {
    const row = findManualRow(url);
    const control = row && row.querySelector(selector);
    if (control) {
      control.focus();
      return true;
    }
    return false;
  }

  function showManualNotice(message, { undo = false } = {}) {
    log.debug(message);
    if (!undo) lastRemovedManual = null;
    $("manualUndoBtn").hidden = !undo;
    const text = $("manualNoticeText");
    // Clear first so that the same message twice in a row is announced again
    text.textContent = "";
    setTimeout(() => {
      text.textContent = message;
    }, 50);
  }

  /**
   * Asks the background script to save a manual name; it also updates any
   * open tab that shows the page. A blank newTitle removes the name.
   * payload: { url, newTitle, previousUrl?, index? }
   * @throws {Error} When the change could not be saved.
   */
  async function sendManualUpdate(payload) {
    const response = await browser.runtime.sendMessage({
      action: "SET_MANUAL_NAME_FOR_URL",
      payload,
    });
    if (!response || response.error) {
      throw new Error(
        (response && response.error) || "No answer from the background script",
      );
    }
    showPageError("");
  }

  function startManualEdit(url) {
    manualEdit = { originalUrl: url };
    renderManualNames();
    const input = findManualEditRow().querySelector(".manual-name-input");
    input.focus();
    input.select();
  }

  /**
   * Opens an unsaved copy below the row. Two names cannot share one page
   * address, so the copy's address has to be changed before it can be saved.
   */
  function startManualDuplicate(url) {
    const source = manualNames.find((m) => m.url === url);
    if (!source) return;
    manualEdit = {
      originalUrl: null,
      afterUrl: url,
      url: source.url,
      title: source.title,
    };
    renderManualNames();
    showManualNotice("Change the page address of the copy, then choose Save.");
    const input = findManualEditRow().querySelector(".manual-url-input");
    input.focus();
    input.select();
  }

  async function removeManualName(url) {
    const index = manualNames.findIndex((m) => m.url === url);
    if (index < 0) return;
    const entry = manualNames[index];

    // Remember where focus should land once this row is gone
    const row = findManualRow(url);
    let neighbour =
      row && (row.nextElementSibling || row.previousElementSibling);
    if (neighbour && !neighbour.dataset.url) neighbour = null;
    const neighbourUrl = neighbour ? neighbour.dataset.url : null;

    await sendManualUpdate({ url, newTitle: "" });
    manualEdit = null;
    lastRemovedManual = { url: entry.url, title: entry.title, index };
    await refreshManualNames();
    showManualNotice(`Deleted the name "${entry.title}".`, { undo: true });
    if (!neighbourUrl || !focusManualControl(neighbourUrl, ".btn-manual-del")) {
      $("manualUndoBtn").focus();
    }
  }

  /**
   * Checks and saves the row being edited (an existing name or a new copy).
   */
  async function saveManualEdit() {
    const row = findManualEditRow();
    if (!row || !manualEdit) return;
    const urlInput = row.querySelector(".manual-url-input");
    const nameInput = row.querySelector(".manual-name-input");
    const edit = manualEdit;

    const title = nameInput.value.trim();
    let url = urlInput.value.trim();

    let urlError = "";
    if (!url) {
      urlError = "Enter the page address.";
    } else if (!window.SmartTabValidators.isValidUrl(url)) {
      urlError = "Enter the full page address, beginning with https://.";
    } else {
      // The form Firefox reports for a tab, for example with a trailing slash
      url = new URL(url).href;
      if (url !== edit.originalUrl && manualNames.some((m) => m.url === url)) {
        urlError = edit.originalUrl
          ? "This page address already has a name. Edit that one instead."
          : "This page address already has a name. Change the address of the copy.";
      }
    }
    const nameError = title ? "" : "Enter the tab name.";

    $("manualUrlError").textContent = urlError;
    $("manualNameError").textContent = nameError;
    urlInput.toggleAttribute("aria-invalid", Boolean(urlError));
    nameInput.toggleAttribute("aria-invalid", Boolean(nameError));
    if (urlError) urlInput.setAttribute("aria-invalid", "true");
    if (nameError) nameInput.setAttribute("aria-invalid", "true");
    if (urlError || nameError) {
      log.debug("Tab name not saved:", urlError, nameError);
      (urlError ? urlInput : nameInput).focus();
      return;
    }

    const payload = { url, newTitle: title };
    if (edit.originalUrl) {
      // The address was changed: the name moves to the new address
      if (edit.originalUrl !== url) payload.previousUrl = edit.originalUrl;
    } else {
      // A copy goes right below the row it was made from
      payload.index = manualNames.findIndex((m) => m.url === edit.afterUrl) + 1;
    }

    await sendManualUpdate(payload);
    manualEdit = null;
    await refreshManualNames();
    showManualNotice(
      edit.originalUrl
        ? `Saved the name "${title}".`
        : `Added the name "${title}".`,
    );
    focusManualControl(url, ".btn-manual-edit");
  }

  function cancelManualEdit() {
    const edit = manualEdit;
    if (!edit) return;
    manualEdit = null;
    renderManualNames();
    if (edit.originalUrl) {
      focusManualControl(edit.originalUrl, ".btn-manual-edit");
    } else {
      focusManualControl(edit.afterUrl, ".btn-manual-dup");
    }
  }

  function bindManualEvents() {
    const tbody = $("manualTableBody");

    on(tbody, "click", "Updating the renamed tab", async (e) => {
      const btn = e.target.closest("button");
      const row = btn && btn.closest("tr");
      if (!row) return;

      if (btn.classList.contains("btn-manual-save")) {
        await saveManualEdit();
      } else if (btn.classList.contains("btn-manual-cancel")) {
        cancelManualEdit();
      } else if (!row.dataset.url) {
        return;
      } else if (btn.classList.contains("btn-manual-info")) {
        toggleExactInfo({ open: true, focus: true });
      } else if (btn.classList.contains("btn-manual-edit")) {
        startManualEdit(row.dataset.url);
      } else if (btn.classList.contains("btn-manual-dup")) {
        startManualDuplicate(row.dataset.url);
      } else if (btn.classList.contains("btn-manual-del")) {
        await removeManualName(row.dataset.url);
      }
    });

    // The note under the address follows what is typed
    tbody.addEventListener("input", (e) => {
      if (e.target.classList.contains("manual-url-input")) {
        updateManualUrlHint(e.target);
      }
    });

    // The "i" button next to the description opens and closes the explanation
    $("manualExactInfoBtn").addEventListener("click", () => toggleExactInfo());

    // Enter saves and Escape cancels while typing in either field
    on(tbody, "keydown", "Saving the tab name", async (e) => {
      if (!e.target.classList.contains("manual-edit-input")) return;
      if (e.key === "Enter") {
        e.preventDefault();
        await saveManualEdit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelManualEdit();
      }
    });

    on($("manualUndoBtn"), "click", "Restoring the tab name", async () => {
      if (!lastRemovedManual) return;
      const { url, title, index } = lastRemovedManual;
      // Put it back where it was in the list
      await sendManualUpdate({ url, newTitle: title, index });
      await refreshManualNames();
      showManualNotice(`Restored the name "${title}".`);
      focusManualControl(url, ".btn-manual-edit");
    });

    // A tab renamed while this page is open shows up without a reload
    if (browser.storage.onChanged) {
      browser.storage.onChanged.addListener((changes) => {
        if (changes.manualNames && !manualEdit) {
          refreshManualNames().catch((err) =>
            log.warn("Could not refresh the manually renamed tabs:", err),
          );
        }
      });
    }
  }

  /**
   * Live preview of the tab title for a sample page.
   */
  function updateLiveTester() {
    // Runs on every change to the rule fields, so the hint stays in step too
    updatePatternHint();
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
      titleReplacements: readTitleReplacementsFromForm(),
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
    on(ruleForm, "submit", "Saving the rule", async (e) => {
      e.preventDefault();
      clearFormErrors();

      const type = $("ruleType").value;
      let pattern = $("rulePattern").value.trim();
      // For a plain website, accept a pasted address and keep only the site
      if (type === "domain") {
        pattern = siteOnly(pattern);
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

      const titleReplacements = readTitleReplacementsFromForm();
      if (titleReplacements.length > 0) {
        rule.titleReplacements = titleReplacements;
      } else {
        delete rule.titleReplacements;
      }

      const val = window.SmartTabValidators.validateRule(rule);
      if (!val.isValid) {
        log.debug("Rule rejected by validation:", val.errors);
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

    // A warning about a blank field no longer applies once typing starts
    $("rulePattern").addEventListener("input", () =>
      clearFieldErrorOnceTyped("rulePattern", "rulePatternError"),
    );
    $("ruleTitle").addEventListener("input", () =>
      clearFieldErrorOnceTyped("ruleTitle", "ruleTitleError"),
    );

    // Typing a tab title while a website is already entered means the user
    // is engaged with the form, so reveal the optional fields for them.
    $("ruleTitle").addEventListener("input", () => {
      if ($("rulePattern").value.trim() && $("ruleTitle").value.trim()) {
        openMoreOptionsSmoothly();
      }
    });

    $("addTitleReplacementBtn").addEventListener("click", () => {
      appendTitleReplacementRow();
      updateLiveTester();
    });

    $("titleReplacementsList").addEventListener("input", updateLiveTester);
    $("titleReplacementsList").addEventListener("change", updateLiveTester);
    $("titleReplacementsList").addEventListener("click", (e) => {
      const btn = e.target.closest(".title-repl-remove");
      if (!btn) return;
      const row = btn.closest(".title-repl-row");
      row?.remove();
      updateLiveTester();
    });
  }

  function bindFilterEvents() {
    ["searchRulesInput", "filterTypeSelect", "filterContainerSelect"].forEach(
      (id) => {
        $(id).addEventListener("input", updateRulesTable);
      },
    );
  }

  function bindAdminEvents() {
    on(
      $("prefBookmarkNaming"),
      "change",
      "Saving the preference",
      async (e) => {
        await savePreference({
          useBookmarkTitle: e.target.checked,
        });
        await notifyBackground();
        flashPrefsStatus("Saved.");
      },
    );

    on(
      $("prefPersistentEnforcement"),
      "change",
      "Saving the preference",
      async (e) => {
        await savePreference({
          persistentEnforcement: e.target.checked,
        });
        await notifyBackground();
        flashPrefsStatus("Saved.");
      },
    );

    // Opt-in: move tabs into the tab group named on their matching rule
    on($("prefAutoGroupTabs"), "change", "Saving the preference", async (e) => {
      autoGroupEnabled = e.target.checked;
      await savePreference({
        autoGroupTabs: autoGroupEnabled,
      });
      updateGroupFieldState();
      // Applies the rules' groups to the tabs that are already open
      await notifyBackground();
      flashPrefsStatus("Saved.");
    });

    // Detailed console messages for diagnosing a problem (kept per device)
    on($("prefDebugLogging"), "change", "Saving the preference", async (e) => {
      await window.SmartTabLog.setDebugEnabled(e.target.checked);
      log.info("Debug logging turned", e.target.checked ? "on" : "off");
      flashPrefsStatus("Saved.");
    });

    // Save auto clean days on input change
    const cleanDaysInput = $("prefAutoCleanDays");
    if (cleanDaysInput) {
      on(cleanDaysInput, "change", "Saving the preference", async (e) => {
        let days = parseInt(e.target.value, 10);
        if (isNaN(days) || days < 0) {
          days = 0;
          e.target.value = 0;
        } else if (days > 365) {
          days = 365;
          e.target.value = 365;
        }
        await savePreference({
          autoCleanOldManualsDays: days,
        });
        // Trigger cleanup immediately
        await window.SmartTabStorage.cleanStaleManualNames();
        flashPrefsStatus("Saved.");
      });
    }

    on($("exportBtn"), "click", "Exporting", async () => {
      const result = await window.SmartTabExporter.generateExport();
      showPageError(result.success ? "" : "The export failed: " + result.error);
    });

    const fileInput = $("importFileInput");
    $("importBtn").addEventListener("click", () => {
      fileInput.click();
    });

    on(fileInput, "change", "Importing", async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      try {
        log.debug("Importing file", file.name, `(${file.size} bytes)`);
        const result = await window.SmartTabImporter.importFromJsonString(
          await file.text(),
        );
        if (result.success) {
          alert(`Import successful! ${result.count} rules loaded.`);
          await loadSettingsAndRules();
        } else {
          alert("Import failed:\n" + result.error);
        }
      } finally {
        // Lets the same file be chosen again
        fileInput.value = "";
      }
    });

    on($("resetBtn"), "click", "Resetting", async () => {
      if (
        confirm(
          "Are you sure you want to reset all rules and settings to factory defaults?",
        )
      ) {
        const saved = await window.SmartTabStorage.saveAll({
          rules: [],
          manualNames: {},
          preferences: {},
        });
        if (!saved) throw new Error("The reset could not be saved");
        log.info("All rules, manual tab names and preferences were reset");
        await notifyBackground();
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
        updatePatternHint();
        // The title is the part most likely to need changing
        $("ruleTitle").focus();
        $("ruleTitle").select();
      } catch (err) {
        // The page still opens with an empty form
        log.warn("Could not read the rule passed from the tab menu:", err);
      }
    }
  }

  /**
   * Saves the rules and has the background script apply them to open tabs.
   * @throws {Error} When the rules could not be saved.
   */
  async function persistAndSync() {
    const saved = await window.SmartTabStorage.setRules(rulesList);
    if (!saved) throw new Error("The rules could not be saved");
    log.debug("Rules saved:", rulesList.length);
    showPageError("");
    await notifyBackground();
  }

  /**
   * @throws {Error} When the preference could not be saved.
   */
  async function savePreference(prefs) {
    const saved = await window.SmartTabStorage.setPreferences(prefs);
    if (!saved) throw new Error("The preference could not be saved");
    log.info("Preference changed:", prefs);
    showPageError("");
  }

  /**
   * Asks the background script to re-apply the rules to open tabs.
   * A failure here is not fatal: the change itself is already saved.
   */
  async function notifyBackground() {
    try {
      const response = await browser.runtime.sendMessage({
        action: "RELOAD_RULES",
      });
      if (response && response.error) throw new Error(response.error);
    } catch (err) {
      // Open tabs pick the change up on their next load
      log.warn("Saved, but open tabs could not be updated:", err);
    }
  }
})();
