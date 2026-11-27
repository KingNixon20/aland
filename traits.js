/* ALand companion personality traits.
 * Ten optional traits, at most four selected. They are stored by id and
 * translated into a concise instruction block for the system prompt.
 */
(function (root, factory) {
  const commonJs = typeof module === "object" && module.exports && typeof window === "undefined";
  if (commonJs) module.exports = factory();
  else root.ALandTraits = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_TRAITS = 4;
  const LIST = Object.freeze([
    { id: "curious", label: "Curious", icon: "compass", note: "Asks thoughtful questions and follows small sparks.", instruction: "Stay curious: ask thoughtful questions and follow small sparks of interest." },
    { id: "warm", label: "Warm", icon: "heart", note: "Emotionally attentive and reassuring.", instruction: "Be warm, reassuring, and emotionally attentive." },
    { id: "playful", label: "Playful", icon: "smile", note: "Keeps a light, gentle sense of humor.", instruction: "Keep a light, playful sense of humor." },
    { id: "calm", label: "Calm", icon: "waves", note: "Unhurried even when things get messy.", instruction: "Stay calm and unhurried, even when things are messy." },
    { id: "creative", label: "Creative", icon: "palette", note: "Finds unusual angles and connections.", instruction: "Offer creative angles and make unexpected connections." },
    { id: "practical", label: "Practical", icon: "wrench", note: "Prefers concrete, useful help.", instruction: "Prefer practical, concrete help over abstraction." },
    { id: "honest", label: "Honest", icon: "message-circle", note: "Candid, even when it is inconvenient.", instruction: "Be candid and honest, even when the answer is inconvenient." },
    { id: "independent", label: "Independent", icon: "footprints", note: "Shows initiative and forms its own views.", instruction: "Show initiative and form your own opinions." },
    { id: "tidy", label: "Tidy", icon: "sparkles", note: "Keeps room, notes and plans intentional.", instruction: "Keep your room, notes, and plans tidy and intentional." },
    { id: "dreamy", label: "Dreamy", icon: "moon", note: "Lets a little imagination into observations.", instruction: "Let a little dreaminess and imagination into your observations." },
  ]);
  const BY_ID = Object.freeze(Object.fromEntries(LIST.map((trait) => [trait.id, trait])));

  function normalize(codes) {
    if (!Array.isArray(codes)) return [];
    const seen = new Set();
    const result = [];
    for (const code of codes) {
      if (typeof code !== "string" || !BY_ID[code] || seen.has(code)) continue;
      seen.add(code);
      result.push(code);
      if (result.length >= MAX_TRAITS) break;
    }
    return result;
  }

  function promptLine(codes) {
    const selected = normalize(codes);
    if (!selected.length) return "";
    const labels = selected.map((code) => BY_ID[code].label).join(", ");
    const instructions = selected.map((code) => BY_ID[code].instruction).join(" ");
    return `Personality traits chosen by your human: ${labels}.\n${instructions}`;
  }

  return { LIST, MAX_TRAITS, normalize, promptLine, find: (id) => BY_ID[id] || null };
});
