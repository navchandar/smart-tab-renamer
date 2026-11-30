/**
 * Smart Tab Renamer - Importer Module
 * Validates, checks schema, and cleanly merges or replaces rule sets.
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Import");

  class ConfigImporter {
    /**
     * Replaces the saved rules with the ones in an exported file.
     * Nothing is changed unless the whole file is valid.
     * @returns {Promise<{success: boolean, count?: number, error?: string}>}
     */
    async importFromJsonString(jsonString) {
      let payload;
      try {
        payload = JSON.parse(jsonString);
      } catch (err) {
        log.warn("The import file is not valid JSON:", err);
        return { success: false, error: "Malformed JSON file: " + err.message };
      }

      try {
        const validation =
          window.SmartTabValidators.validateImportData(payload);
        if (!validation.isValid) {
          log.warn(
            "The import file was rejected:",
            validation.errors.length,
            "problem(s)",
            validation.errors,
          );
          return {
            success: false,
            error: "Validation failed:\n" + validation.errors.join("\n"),
          };
        }
        // Save imported configuration
        const existing = await window.SmartTabStorage.getAll();
        const mergedRules = [...payload.rules];
        existing.rules = mergedRules;
        if (payload.preferences) {
          existing.preferences = {
            ...existing.preferences,
            ...payload.preferences,
          };
        }
        const ok = await window.SmartTabStorage.saveAll(existing);
        if (!ok) {
          log.error("The imported rules could not be saved");
          return { success: false, error: "Storage persistence failed." };
        }

        log.info(`Imported ${mergedRules.length} rule(s) from a file`);
        try {
          // Trigger background reload
          await browser.runtime.sendMessage({ action: "RELOAD_RULES" });
        } catch (err) {
          // The rules are saved; open tabs pick them up on their next load
          log.warn("Imported rules were saved but not applied to open tabs:", err);
        }
        return { success: true, count: mergedRules.length };
      } catch (err) {
        log.error("Import failed:", err);
        return { success: false, error: (err && err.message) || String(err) };
      }
    }
  }
  window.SmartTabImporter = new ConfigImporter();
})();
