/* ALand token pricing helper.
 *
 * Pure, dependency-free module retained for AL formatting and provider-cost
 * arithmetic. Local token counts are not used for billing or counters anymore:
 * only usage reported by the upstream provider API is authoritative.
 *
 * In the browser it is loaded as a classic script before app.js and exposed as
 * window.ALandTokenizer. In Node it is require()-able for tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandTokenizer = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function isCjk(code) {
    return (code >= 0x3040 && code <= 0x30ff)
      || (code >= 0x3400 && code <= 0x9fff)
      || (code >= 0xac00 && code <= 0xd7af);
  }

  function isWordChar(code) {
    if (code < 128) return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    if (code >= 0x2000 && code <= 0x206f) return false; // general punctuation
    if (code >= 0x2190 && code <= 0x2bff) return false; // arrows, math, symbols
    if (code >= 0x3000 && code <= 0x303f) return false; // CJK punctuation
    if (code >= 0xfe00 && code <= 0xfe0f) return false; // variation selectors
    if (code >= 0x1f000) return false; // emoji and pictographs
    return true;
  }

  function wordTokens(length, hasDigit) {
    if (hasDigit) return Math.max(1, Math.ceil(length / 3));
    if (length <= 5) return 1;
    if (length <= 9) return 2;
    return Math.ceil(length / 4);
  }

  function count(text) {
    const value = typeof text === "string" ? text : String(text === undefined || text === null ? "" : text);
    if (!value) return 0;
    const normalized = value.normalize ? value.normalize("NFKC") : value;
    let tokens = 0;
    let wordLength = 0;
    let wordHasDigit = false;
    const flush = () => {
      if (!wordLength) return;
      tokens += wordTokens(wordLength, wordHasDigit);
      wordLength = 0;
      wordHasDigit = false;
    };
    for (const character of normalized) {
      const code = character.codePointAt(0);
      if (character === "\n") {
        flush();
        tokens += 1;
      } else if (/\s/.test(character)) {
        flush();
      } else if (isCjk(code)) {
        flush();
        tokens += 1;
      } else if (isWordChar(code)) {
        wordLength += 1;
        if (code >= 48 && code <= 57) wordHasDigit = true;
      } else {
        flush();
        tokens += 1;
      }
    }
    flush();
    return tokens;
  }

  function countMessages(messages) {
    if (!Array.isArray(messages)) return 0;
    let total = 3;
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      total += 4 + count(message.content !== undefined ? message.content : message.text);
    }
    return total;
  }

  const TOKENS_PER_AL = 26000;

  function costAL(tokens) {
    const value = Number(tokens);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round((value / TOKENS_PER_AL) * 1000) / 1000;
  }

  function formatAL(value) {
    const number = Math.round((Number(value) || 0) * 1000) / 1000;
    if (Number.isInteger(number)) return String(number);
    return number.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  }

  function chargeFor(tokens, balance) {
    const total = Math.max(0, Math.round(Number(tokens) || 0));
    const cost = costAL(total);
    const available = Math.max(0, Number(balance) || 0);
    const charged = Math.min(available, cost);
    return {
      total,
      cost,
      charged: Math.round(charged * 1000) / 1000,
      shortfall: Math.round((cost - charged) * 1000) / 1000,
      balance: Math.round(Math.max(0, available - charged) * 1000) / 1000,
    };
  }

  return {
    count,
    tokenize: count,
    countMessages,
    costAL,
    formatAL,
    chargeFor,
    RATE_TOKENS_PER_AL: TOKENS_PER_AL,
  };
});
