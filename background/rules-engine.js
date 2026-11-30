/**
 * Smart Tab Renamer - Rules Engine
 * High-performance rule execution with priority indexing and precompiled regex cache.
 * Evaluates in priority order: Exact URL > Path Prefix > Domain > Subdomain Wildcard > Regex.
 */
(() => {
  "use strict";

  const log = window.SmartTabLog.create("Rules");

  class RulesEngine {
    constructor() {
      this.regexCache = new Map();
      this.rules = [];
      // Resolves once the stored rules are loaded (the background page can wake up cold)
      this.ready = this.init();
    }

    async init() {
      try {
        await this.reloadRules();
      } catch (err) {
        // Without rules the extension still works for manual names
        log.error("Could not load the rules:", err);
      }
    }

    async reloadRules() {
      this.rules = await window.SmartTabStorage.getRules();
      this.regexCache.clear();

      // Precompile regexes for immediate execution
      this.rules.forEach((rule) => {
        if (rule.enabled && rule.type === "regex") {
          try {
            this.regexCache.set(rule.id, new RegExp(rule.pattern));
          } catch (err) {
            // The rule is skipped; every other rule keeps working
            log.warn(
              `Rule ${rule.id} has an invalid regular expression and is ignored:`,
              rule.pattern,
              err,
            );
          }
        }
      });
      log.debug(
        "Rules loaded:",
        this.rules.length,
        "total,",
        this.rules.filter((r) => r.enabled).length,
        "enabled",
      );
    }

    /**
     * Determines highest priority match for a given URL and container context.
     * @param {string} rawUrl Current Tab URL
     * @param {string} cookieStoreId Tab's container store ID
     * @returns {Object|null} Matching rule and regex capture array if any.
     */
    findMatchingRule(rawUrl, cookieStoreId = "firefox-default") {
      if (
        !rawUrl ||
        rawUrl.startsWith("about:") ||
        rawUrl.startsWith("moz-extension:")
      ) {
        return null;
      }

      let parsedUrl = null;
      try {
        parsedUrl = new URL(rawUrl);
      } catch (err) {
        log.debug("Address cannot be matched against rules:", rawUrl);
        return null;
      }

      const activeRules = this.rules.filter((r) => {
        if (!r.enabled) return false;
        if (
          r.containerId &&
          r.containerId !== "any" &&
          r.containerId !== cookieStoreId
        ) {
          return false;
        }
        return true;
      });

      // Sort order by priority ascending (1 is highest priority)
      activeRules.sort((a, b) => (a.priority || 50) - (b.priority || 50));

      for (const rule of activeRules) {
        let matchData;
        try {
          matchData = this.checkRuleMatch(rule, parsedUrl, rawUrl);
        } catch (err) {
          // A damaged rule (for example from a hand-edited import) is skipped
          log.warn(`Rule ${rule.id} could not be checked and is skipped:`, err);
          continue;
        }
        if (matchData.isMatch) {
          log.debug(
            `Rule ${rule.id} (${rule.type}: ${rule.pattern}) matches`,
            rawUrl,
          );
          return {
            rule,
            regexMatches: matchData.regexMatches || [],
          };
        }
      }

      log.debug("No rule matches", rawUrl);
      return null;
    }

    checkRuleMatch(rule, parsedUrl, rawUrl) {
      if (typeof rule.pattern !== "string") {
        throw new TypeError("Rule has no pattern");
      }
      const pattern = rule.pattern.trim();

      switch (rule.type) {
        case "exact": {
          return { isMatch: rawUrl === pattern };
        }

        case "prefix": {
          return { isMatch: rawUrl.startsWith(pattern) };
        }

        case "domain": {
          const host = parsedUrl.hostname.toLowerCase();
          const cleanPattern = pattern.toLowerCase().replace(/^www\./, "");
          const cleanHost = host.replace(/^www\./, "");
          return { isMatch: cleanHost === cleanPattern };
        }

        case "subdomain": {
          const host = parsedUrl.hostname.toLowerCase();
          let baseDomain = pattern.toLowerCase();
          if (baseDomain.startsWith("*.")) {
            baseDomain = baseDomain.slice(2);
          }
          const isMatch =
            host === baseDomain || host.endsWith("." + baseDomain);
          return { isMatch };
        }

        case "regex": {
          let compiled = this.regexCache.get(rule.id);
          if (!compiled) {
            try {
              compiled = new RegExp(rule.pattern);
              this.regexCache.set(rule.id, compiled);
            } catch {
              return { isMatch: false };
            }
          }
          const matches = compiled.exec(rawUrl);
          return {
            isMatch: Boolean(matches),
            regexMatches: matches ? Array.from(matches) : [],
          };
        }

        default:
          return { isMatch: false };
      }
    }
  }

  window.SmartTabRulesEngine = new RulesEngine();
})();
