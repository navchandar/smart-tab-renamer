/**
 * Smart Tab Renamer - Templates Engine
 * Resolves template tags (%title%, %hostname%, %path%, %url%, %container%) and regex capture groups ($1..$9).
 */
(() => {
  "use strict";

  const sanitize =
    window.SmartTabTitleSanitize &&
    typeof window.SmartTabTitleSanitize.sanitize === "function"
      ? window.SmartTabTitleSanitize.sanitize.bind(window.SmartTabTitleSanitize)
      : (value) => (value == null ? "" : String(value));

  class TemplateEngine {
    /**
     * Applies ordered find/replace steps to a page title (literal or RegExp).
     * @param {string} text
     * @param {Array<{find: string, replace?: string, regex?: boolean}>} steps
     * @returns {string}
     */
    applyTitleReplacements(text, steps) {
      let output = sanitize(text);
      if (!Array.isArray(steps) || steps.length === 0) {
        return output;
      }

      try {
        for (const step of steps) {
          if (!step || typeof step.find !== "string" || step.find === "") {
            continue;
          }
          const find = sanitize(step.find);
          if (!find) continue;
          const replacement = sanitize(
            typeof step.replace === "string" ? step.replace : "",
          );
          if (step.regex) {
            try {
              output = output.replace(new RegExp(find, "g"), replacement);
            } catch {
              // Invalid regex on a saved rule is skipped at runtime
            }
          } else {
            output = output.replaceAll(find, replacement);
          }
          output = sanitize(output);
        }
      } catch {
        return sanitize(text);
      }

      return output;
    }

    /**
     * Resolves all variables and regex replacements.
     * @param {string} template Replacement text template.
     * @param {Object} context Context data: { rawTitle, url, containerName, regexMatches, titleReplacements }
     * @returns {string} Final resolved title.
     */
    resolve(template, context = {}) {
      try {
        if (typeof template !== "string" || !template) {
          return sanitize(context.rawTitle);
        }

        let parsedUrl = null;
        try {
          if (context.url) {
            parsedUrl = new URL(context.url);
          }
        } catch {
          parsedUrl = {
            hostname: "",
            pathname: "",
            href: sanitize(context.url),
          };
        }

        let output = template;

        let pageTitle = sanitize(context.rawTitle);
        if (context.titleReplacements?.length) {
          pageTitle = this.applyTitleReplacements(
            pageTitle,
            context.titleReplacements,
          );
        }

        const tokenMap = {
          "%title%": pageTitle,
          "%hostname%": parsedUrl ? sanitize(parsedUrl.hostname) : "",
          "%path%": parsedUrl ? sanitize(parsedUrl.pathname) : "",
          "%url%": sanitize(context.url),
          "%container%": sanitize(context.containerName) || "Default",
        };

        for (const [token, value] of Object.entries(tokenMap)) {
          output = output.replaceAll(token, value);
        }

        if (
          Array.isArray(context.regexMatches) &&
          context.regexMatches.length > 0
        ) {
          output = output.replace(/\$([0-9]{1,2})/g, (match, digit) => {
            const index = parseInt(digit, 10);
            const captured = context.regexMatches[index];
            return typeof captured === "string" ? sanitize(captured) : match;
          });
        }

        return sanitize(
          output
            .replace(/[\r\n]+/g, " ")
            .replace(/\s{2,}/g, " ")
            .trim(),
        );
      } catch {
        return sanitize(context.rawTitle);
      }
    }
  }

  window.SmartTabTemplates = new TemplateEngine();
})();
