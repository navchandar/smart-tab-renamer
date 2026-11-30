/**
 * Safe coercion for tab titles: missing values, bad types, control chars, lone surrogates.
 */
(() => {
  "use strict";

  const MAX_TAB_TITLE_LENGTH = 1024;

  function stripLoneSurrogates(text) {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += text[i] + text[i + 1];
          i++;
        } else {
          out += "\uFFFD";
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        out += "\uFFFD";
      } else {
        out += text[i];
      }
    }
    return out;
  }

  /**
   * @param {unknown} value
   * @returns {string} Always a string; never throws.
   */
  function sanitizeTitleText(value) {
    if (value == null) return "";

    let text;
    try {
      text = typeof value === "string" ? value : String(value);
    } catch {
      return "";
    }

    text = text.replace(/\0/g, "");
    text = text.replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
    text = stripLoneSurrogates(text);

    if (text.length > MAX_TAB_TITLE_LENGTH) {
      text = text.slice(0, MAX_TAB_TITLE_LENGTH);
    }

    return text;
  }

  window.SmartTabTitleSanitize = {
    sanitize: sanitizeTitleText,
    MAX_TAB_TITLE_LENGTH,
  };
})();
