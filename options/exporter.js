/**
 * Smart Tab Renamer - Exporter Module
 * Generates verified JSON export dumps without tracking tokens or stale states.
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Export");

  class ConfigExporter {
    /**
     * Downloads the rules and preferences as a JSON file.
     * @returns {Promise<{success: boolean, count?: number, error?: string}>}
     */
    async generateExport() {
      let url = null;
      try {
        const data = await window.SmartTabStorage.getAll();
        const exportObject = {
          version: 1,
          exportedAt: new Date().toISOString(),
          rules: data.rules || [],
          preferences: data.preferences || {},
        };

        const blob = new Blob([JSON.stringify(exportObject, null, 2)], {
          type: "application/json",
        });

        url = URL.createObjectURL(blob);
        const downloadAnchor = document.createElement("a");
        downloadAnchor.href = url;
        downloadAnchor.download = `smart-tab-renamer-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        document.body.removeChild(downloadAnchor);

        log.info(`Exported ${exportObject.rules.length} rule(s) to a file`);
        return { success: true, count: exportObject.rules.length };
      } catch (err) {
        log.error("Export failed:", err);
        return { success: false, error: (err && err.message) || String(err) };
      } finally {
        if (url) URL.revokeObjectURL(url);
      }
    }
  }

  window.SmartTabExporter = new ConfigExporter();
})();
