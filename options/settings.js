/**
 * Smart Tab Renamer - Settings Page Controller
 */
(() => {
  "use strict";

  let rulesList = [];
  let containersList = [];

  document.addEventListener("DOMContentLoaded", async () => {
    await initContainers();
    await loadSettingsAndRules();
    bindFormEvents();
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

    const quickSelect = document.getElementById("quickContainer");
    const advSelect = document.getElementById("advContainer");
    const filterSelect = document.getElementById("filterContainerSelect");

    // DOM-safe population without innerHTML
    populateSelect(quickSelect, standardOptions, false);
    populateSelect(advSelect, standardOptions, false);
    populateSelect(filterSelect, standardOptions, true);
  }

  async function loadSettingsAndRules() {
    rulesList = await window.SmartTabStorage.getRules();
    const prefs = await window.SmartTabStorage.getPreferences();

    document.getElementById("prefBookmarkNaming").checked = Boolean(
      prefs.useBookmarkTitle,
    );
    document.getElementById("prefPersistentEnforcement").checked = Boolean(
      prefs.persistentEnforcement,
    );

    // Set the value of the auto clean days input
    const cleanDaysInput = document.getElementById("prefAutoCleanDays");
    if (cleanDaysInput) {
      cleanDaysInput.value =
        typeof prefs.autoCleanOldManualsDays === "number"
          ? prefs.autoCleanOldManualsDays
          : 30;
    }

    updateRulesTable();
  }

  /**
   * DOM-safe rendering of the Rules Table
   */
  function updateRulesTable() {
    const tbody = document.getElementById("rulesTableBody");
    const filterType = document.getElementById("filterTypeSelect").value;
    const filterContainer = document.getElementById(
      "filterContainerSelect",
    ).value;
    const search = document
      .getElementById("searchRulesInput")
      .value.toLowerCase()
      .trim();

    document.getElementById("ruleCountBadge").textContent =
      `${rulesList.length} Rules`;

    const filtered = rulesList.filter((rule) => {
      if (filterType !== "all" && rule.type !== filterType) return false;
      if (filterContainer !== "all") {
        const targetContainer = rule.containerId || "any";
        if (targetContainer !== filterContainer) return false;
      }
      if (search) {
        const inPattern = (rule.pattern || "").toLowerCase().includes(search);
        const inRepl = (rule.replacement || "").toLowerCase().includes(search);
        if (!inPattern && !inRepl) return false;
      }
      return true;
    });

    // Clear existing table content safely
    tbody.replaceChildren();

    if (filtered.length === 0) {
      const emptyRow = document.createElement("tr");
      const emptyCell = document.createElement("td");
      emptyCell.colSpan = 7;
      emptyCell.style.textAlign = "center";
      emptyCell.style.padding = "24px";
      emptyCell.style.color = "var(--text-muted)";
      emptyCell.textContent = "No rules match your filter criteria.";
      emptyRow.appendChild(emptyCell);
      tbody.appendChild(emptyRow);
      return;
    }

    // Build each row using safe document.createElement / textContent
    filtered.forEach((rule) => {
      const containerObj = containersList.find(
        (c) => c.id === rule.containerId,
      );
      const containerLabel =
        rule.containerId === "any"
          ? "Any"
          : containerObj
            ? containerObj.name
            : "Default";

      const tr = document.createElement("tr");
      tr.dataset.id = rule.id;

      // 1. Enable Checkbox Cell
      const tdActive = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "rule-enable-toggle";
      checkbox.checked = Boolean(rule.enabled);
      tdActive.appendChild(checkbox);
      tr.appendChild(tdActive);

      // 2. Type Badge Cell
      const tdType = document.createElement("td");
      const typeBadge = document.createElement("span");
      typeBadge.className = "badge badge-info";
      typeBadge.textContent = rule.type;
      tdType.appendChild(typeBadge);
      tr.appendChild(tdType);

      // 3. Pattern Cell
      const tdPattern = document.createElement("td");
      const codeElem = document.createElement("code");
      codeElem.textContent = rule.pattern;
      tdPattern.appendChild(codeElem);
      tr.appendChild(tdPattern);

      // 4. Replacement Cell
      const tdRepl = document.createElement("td");
      const strongElem = document.createElement("strong");
      strongElem.textContent = rule.replacement;
      tdRepl.appendChild(strongElem);
      tr.appendChild(tdRepl);

      // 5. Container Badge Cell
      const tdContainer = document.createElement("td");
      const containerBadge = document.createElement("span");
      containerBadge.className = "badge";
      containerBadge.textContent = containerLabel;
      tdContainer.appendChild(containerBadge);
      tr.appendChild(tdContainer);

      // 6. Priority Cell
      const tdPriority = document.createElement("td");
      tdPriority.textContent = String(rule.priority || 50);
      tr.appendChild(tdPriority);

      // 7. Action Buttons Cell
      const tdActions = document.createElement("td");
      const actionGroup = document.createElement("div");
      actionGroup.className = "action-buttons";

      const btnDup = document.createElement("button");
      btnDup.className = "btn-icon btn-dup";
      btnDup.title = "Duplicate Rule";
      btnDup.textContent = "⧉";

      const btnUp = document.createElement("button");
      btnUp.className = "btn-icon btn-up";
      btnUp.title = "Move Up";
      btnUp.textContent = "↑";

      const btnDown = document.createElement("button");
      btnDown.className = "btn-icon btn-down";
      btnDown.title = "Move Down";
      btnDown.textContent = "↓";

      const btnDel = document.createElement("button");
      btnDel.className = "btn-icon btn-del";
      btnDel.title = "Delete Rule";
      btnDel.textContent = "✕";

      actionGroup.append(btnDup, btnUp, btnDown, btnDel);
      tdActions.appendChild(actionGroup);
      tr.appendChild(tdActions);

      tbody.appendChild(tr);
    });

    attachTableEventHandlers();
  }

  function attachTableEventHandlers() {
    const tbody = document.getElementById("rulesTableBody");

    tbody.querySelectorAll(".rule-enable-toggle").forEach((chk) => {
      chk.addEventListener("change", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        const rule = rulesList.find((r) => r.id === id);
        if (rule) {
          rule.enabled = e.target.checked;
          await persistAndSync();
        }
      });
    });

    tbody.querySelectorAll(".btn-del").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        rulesList = rulesList.filter((r) => r.id !== id);
        await persistAndSync();
        updateRulesTable();
      });
    });

    tbody.querySelectorAll(".btn-dup").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        const rule = rulesList.find((r) => r.id === id);
        if (rule) {
          const clone = structuredClone(rule);
          clone.id = "rule-" + Date.now();
          clone.replacement += " (Copy)";
          rulesList.push(clone);
          await persistAndSync();
          updateRulesTable();
        }
      });
    });

    tbody.querySelectorAll(".btn-up").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        const idx = rulesList.findIndex((r) => r.id === id);
        if (idx > 0) {
          const temp = rulesList[idx - 1];
          rulesList[idx - 1] = rulesList[idx];
          rulesList[idx] = temp;
          await persistAndSync();
          updateRulesTable();
        }
      });
    });

    tbody.querySelectorAll(".btn-down").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const id = e.target.closest("tr").dataset.id;
        const idx = rulesList.findIndex((r) => r.id === id);
        if (idx >= 0 && idx < rulesList.length - 1) {
          const temp = rulesList[idx + 1];
          rulesList[idx + 1] = rulesList[idx];
          rulesList[idx] = temp;
          await persistAndSync();
          updateRulesTable();
        }
      });
    });
  }

  function bindFormEvents() {
    // Quick Rule Form
    const quickForm = document.getElementById("quickRuleForm");
    quickForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const site = document.getElementById("quickSite").value.trim();
      const title = document.getElementById("quickTitle").value.trim();
      const container = document.getElementById("quickContainer").value;

      const pattern = site.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

      const newRule = {
        id: "rule-" + Date.now(),
        enabled: true,
        type: "domain",
        pattern,
        replacement: title,
        containerId: container,
        priority: 30,
        createdAt: Date.now(),
      };

      const val = window.SmartTabValidators.validateRule(newRule);
      if (!val.isValid) {
        alert("Validation error: " + val.errors.join(" "));
        return;
      }

      rulesList.unshift(newRule);
      await persistAndSync();
      updateRulesTable();
      quickForm.reset();
    });

    // Toggle Advanced Form Display
    const toggleAdvBtn = document.getElementById("toggleAdvFormBtn");
    const advContainer = document.getElementById("advRuleFormContainer");
    toggleAdvBtn.addEventListener("click", () => {
      advContainer.classList.toggle("hidden");
    });

    document
      .getElementById("cancelAdvRuleBtn")
      .addEventListener("click", () => {
        advContainer.classList.add("hidden");
      });

    // Advanced Rule Form Submit
    const advForm = document.getElementById("advRuleForm");
    advForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const type = document.getElementById("advType").value;
      const pattern = document.getElementById("advPattern").value.trim();
      const containerId = document.getElementById("advContainer").value;
      const replacement = document
        .getElementById("advReplacement")
        .value.trim();

      const priorityMap = {
        exact: 10,
        prefix: 20,
        domain: 30,
        subdomain: 40,
        regex: 50,
      };

      const newRule = {
        id: "rule-" + Date.now(),
        enabled: true,
        type,
        pattern,
        replacement,
        containerId,
        priority: priorityMap[type] || 50,
        createdAt: Date.now(),
      };

      const val = window.SmartTabValidators.validateRule(newRule);
      const errorDiv = document.getElementById("advPatternError");
      if (!val.isValid) {
        errorDiv.textContent = val.errors.join(" ");
        return;
      }
      errorDiv.textContent = "";

      rulesList.unshift(newRule);
      await persistAndSync();
      updateRulesTable();
      advForm.reset();
      advContainer.classList.add("hidden");
    });

    // Live Sandbox Tester
    const testPatternInput = document.getElementById("advPattern");
    const testReplInput = document.getElementById("advReplacement");
    const testUrlInput = document.getElementById("testInputUrl");
    const testTitleInput = document.getElementById("testInputTitle");
    const liveOutput = document.getElementById("testLiveOutput");

    function updateLiveTester() {
      const pattern = testPatternInput.value;
      const repl = testReplInput.value;
      const url = testUrlInput.value;
      const rawTitle = testTitleInput.value;
      const type = document.getElementById("advType").value;

      if (!pattern || !repl || !url) {
        liveOutput.textContent = "(enter pattern and test values)";
        return;
      }

      let regexMatches = [];
      if (type === "regex") {
        try {
          const re = new RegExp(pattern);
          const m = re.exec(url) || (rawTitle ? re.exec(rawTitle) : null);
          if (m) regexMatches = Array.from(m);
        } catch {
          liveOutput.textContent = "Invalid RegExp";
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

    [testPatternInput, testReplInput, testUrlInput, testTitleInput].forEach(
      (el) => {
        el.addEventListener("input", updateLiveTester);
      },
    );
  }

  function bindFilterEvents() {
    ["searchRulesInput", "filterTypeSelect", "filterContainerSelect"].forEach(
      (id) => {
        document.getElementById(id).addEventListener("input", updateRulesTable);
      },
    );
  }

  function bindAdminEvents() {
    document
      .getElementById("prefBookmarkNaming")
      .addEventListener("change", async (e) => {
        await window.SmartTabStorage.setPreferences({
          useBookmarkTitle: e.target.checked,
        });
        await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
      });

    document
      .getElementById("prefPersistentEnforcement")
      .addEventListener("change", async (e) => {
        await window.SmartTabStorage.setPreferences({
          persistentEnforcement: e.target.checked,
        });
        await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
      });

    // Save auto clean days on input change
    const cleanDaysInput = document.getElementById("prefAutoCleanDays");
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
      });
    }

    document.getElementById("exportBtn").addEventListener("click", async () => {
      await window.SmartTabExporter.generateExport();
    });

    const fileInput = document.getElementById("importFileInput");
    document.getElementById("importBtn").addEventListener("click", () => {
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

    document.getElementById("resetBtn").addEventListener("click", async () => {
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
      }
    });
  }

  function checkQueryPrefills() {
    const params = new URLSearchParams(window.location.search);
    const prefillRaw = params.get("quickPrefill");
    if (prefillRaw) {
      try {
        const data = JSON.parse(decodeURIComponent(prefillRaw));
        if (data.pattern)
          document.getElementById("quickSite").value = data.pattern;
        if (data.replacement)
          document.getElementById("quickTitle").value = data.replacement;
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
