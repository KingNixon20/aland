/* ALand agent output guard.
 *
 * Models occasionally answer with raw JSON control payloads instead of natural
 * language:
 *
 *   {"actions": [{"name": "paint_room_walls", "args": {...}}]}
 *   {"reply": "Yeah, that was getting cave-like..."}
 *
 * This pure module (a) normalizes a model turn into internal actions plus clean
 * user-facing text and (b) is the last line of defense that strips JSON
 * wrappers / blocks action payloads before they reach the chat stream, the
 * activity log, or the header subtitle.
 *
 * In the browser it is loaded before app.js and exposed as window.ALandTextGuard.
 * In Node it is require()-able for tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandTextGuard = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ACTION_KEYS = ["actions", "tool_calls", "toolCalls", "tool_call", "toolCall", "tools"];
  const REPLY_KEYS = ["reply", "message", "text"];
  const ARG_KEYS = ["args", "arguments", "input", "parameters"];
  const META_KEYS = ["quote", "attachment", "note", "memory", "goal", "liveState", "summary", "log"];
  const MAX_NESTING = 2;
  const DSML_MARKER = /[|｜]{1,2}\s*DSML\s*[|｜]{1,2}/i;
  const DSML_TAG = /<\s*\/?\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*[^>]*>/gi;
  const DSML_INVOKE = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*invoke\s*>/gi;
  const DSML_SELF_INVOKE = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*invoke\b([^>]*?)\/\s*>/gi;
  const DSML_PARAMETER = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*parameter\s*>/gi;
  const DSML_CONTAINER = /<\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*(?:calls|function_calls|tool_calls)\b[^>]*>[\s\S]*?<\s*\/\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*(?:calls|function_calls|tool_calls)\s*>/gi;
  // Some models print pseudo tool syntax as chat text, for example:
  //   <b>tool calls:</b>
  //   - decorate_room {itemId:"plant", action:"place"}
  // These lines must never reach a chat bubble; they are parsed into real
  // actions when possible and stripped otherwise.
  const PSEUDO_TOOL_HEADER = /^\s*tool\s*calls?\s*:?\s*$/i;
  const PSEUDO_TOOL_LINE = /^\s*[-*•]?\s*([a-z][a-z0-9_]{2,})\s*[({]\s*([\s\S]*?)\s*[)}]\s*$/i;
  const CHAT_BREAK_TAG = /<\s*\/?\s*(?:br|p|div|li)\b[^>]*>/gi;
  const CHAT_FORMAT_TAG = /<\s*\/?\s*(?:b|strong|i|em|u|s|span|small|code|pre|ul|ol)\b[^>]*>/gi;


  function asText(value) {
    if (typeof value === "string") return value;
    if (value === undefined || value === null) return "";
    return String(value);
  }

  function parseLoose(text) {
    const trimmed = asText(text).trim();
    if (!trimmed) return undefined;
    try { return JSON.parse(trimmed); } catch { /* try a light repair below */ }
    const repaired = trimmed.replace(/,\s*([}\]])/g, "$1");
    if (repaired !== trimmed) {
      try { return JSON.parse(repaired); } catch { /* ignore */ }
    }
    return undefined;
  }

  // Returns the index of the closing brace/bracket that balances `start`, or -1.
  function findBalancedJson(text, start) {
    const open = text[start];
    if (open !== "{" && open !== "[") return -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") inString = false;
        continue;
      }
      if (char === "\"") { inString = true; continue; }
      if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) return index;
        if (depth < 0) return -1;
      }
    }
    return -1;
  }

  function extractJsonEntries(raw) {
    const source = asText(raw);
    const entries = [];
    const covered = [];
    const insideCovered = (index) => covered.some(([start, end]) => index >= start && index < end);

    const fence = /```([a-zA-Z0-9_-]*)\s*\n?([\s\S]*?)```/g;
    let match;
    while ((match = fence.exec(source))) {
      const language = String(match[1] || "").toLowerCase();
      const start = match.index;
      const end = start + match[0].length;
      covered.push([start, end]);
      if (language && language !== "json") continue;
      const value = parseLoose(match[2]);
      if (value !== undefined) entries.push({ start, end, value, fenced: true });
    }

    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char !== "{" && char !== "[") continue;
      if (insideCovered(index)) continue;
      const end = findBalancedJson(source, index);
      if (end < 0) continue;
      const value = parseLoose(source.slice(index, end + 1));
      if (value === undefined) continue;
      entries.push({ start: index, end: end + 1, value, fenced: false });
      covered.push([index, end + 1]);
      index = end;
    }

    entries.sort((a, b) => a.start - b.start);
    return { entries, covered };
  }

  const TOOL_ARGUMENTS_TRUNCATED_ERROR = "Tool arguments were truncated or invalid JSON (likely hit max output tokens). Write fewer/smaller files per call or use single-file updates.";

  function normalizeArgsWithError(rawArgs) {
    let args = rawArgs;
    let error = "";
    if (typeof args === "string") {
      const text = args.trim();
      if (!text) {
        args = {};
      } else {
        args = parseLoose(text);
        if (args === undefined) {
          args = {};
          error = TOOL_ARGUMENTS_TRUNCATED_ERROR;
        }
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      if (!error && args !== undefined && args !== null) error = TOOL_ARGUMENTS_TRUNCATED_ERROR;
      args = {};
    }
    return { args, error };
  }

  function normalizeArgs(rawArgs) {
    return normalizeArgsWithError(rawArgs).args;
  }

  function normalizeAction(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    let name = raw.name || raw.tool || raw.tool_name || raw.toolName;
    let args = raw.args;
    for (const key of ARG_KEYS) {
      if (args === undefined && raw[key] !== undefined) args = raw[key];
    }
    if (raw.function && typeof raw.function === "object" && !Array.isArray(raw.function)) {
      if (!name) name = raw.function.name;
      if (args === undefined) args = raw.function.arguments !== undefined ? raw.function.arguments : raw.function.args;
    }
    if (typeof name !== "string" || !name.trim()) return null;
    const isEnvelope = ACTION_KEYS.some((key) => Object.prototype.hasOwnProperty.call(raw, key))
      || REPLY_KEYS.some((key) => Object.prototype.hasOwnProperty.call(raw, key))
      || Object.prototype.hasOwnProperty.call(raw, "quote")
      || Object.prototype.hasOwnProperty.call(raw, "attachment");
    if (isEnvelope) return null;
    const normalized = normalizeArgsWithError(args);
    const action = { name: name.trim(), args: normalized.args };
    const reported = normalized.error
      || (typeof raw.argumentsError === "string" && raw.argumentsError ? raw.argumentsError : "");
    if (reported) action.argsError = reported;
    return action;
  }

  function collectActions(value, sink, depth = 0) {
    if (!value || typeof value !== "object" || depth > 4) return false;
    let found = false;
    if (Array.isArray(value)) {
      for (const item of value) {
        const action = normalizeAction(item);
        if (action) {
          sink.push(action);
          found = true;
          continue;
        }
        if (item && typeof item === "object" && !Array.isArray(item)) {
          for (const key of ACTION_KEYS) {
            if (Array.isArray(item[key])) found = collectActions(item[key], sink, depth + 1) || found;
          }
        }
      }
      return found;
    }
    for (const key of ACTION_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const nested = value[key];
      if (Array.isArray(nested)) found = collectActions(nested, sink, depth + 1) || found;
      else if (nested && typeof nested === "object") {
        const action = normalizeAction(nested);
        if (action) {
          sink.push(action);
          found = true;
        } else {
          found = collectActions(nested, sink, depth + 1) || found;
        }
      }
    }
    const single = normalizeAction(value);
    if (single) {
      sink.push(single);
      found = true;
    }
    return found;
  }

  function readReply(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "";
    for (const key of REPLY_KEYS) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
    return "";
  }

  function readMetadata(value, sink) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    let found = false;
    for (const key of META_KEYS) {
      const candidate = value[key];
      if (candidate === undefined || candidate === null || candidate === "") continue;
      if (key === "goal" || key === "attachment") {
        if (typeof candidate !== "object" || Array.isArray(candidate)) continue;
      } else if (typeof candidate !== "string") {
        continue;
      }
      sink[key] = candidate;
      found = true;
    }
    return found;
  }

  function normalizeNativeToolCalls(rawCalls) {
    if (!Array.isArray(rawCalls)) return [];
    const calls = [];
    for (const raw of rawCalls) {
      const action = normalizeAction(raw);
      if (action) calls.push(action);
    }
    return calls;
  }

  function looksLikeToolPayload(text) {
    const value = asText(text);
    if (!value.trim()) return false;
    return DSML_MARKER.test(value)
      || /"(?:actions|tool_calls|toolCalls|tool_call)"\s*:/i.test(value)
      || /"function"\s*:\s*\{[^}]*"name"\s*:/i.test(value)
      || /^\s*\[\s*\{\s*"(?:name|tool|tool_name)"\s*:/i.test(value)
      || /"name"\s*:\s*"[^"]+"\s*,\s*"(?:args|arguments|input)"\s*:/i.test(value);
  }

  function looseReply(text) {
    const match = asText(text).match(/"(?:reply|message|text)"\s*:\s*("(?:\\.|[^"\\])*")/i);
    if (!match) return "";
    try {
      const value = JSON.parse(match[1]);
      return typeof value === "string" ? value.trim() : "";
    } catch {
      return "";
    }
  }

  function stripRanges(source, ranges) {
    let output = source;
    const sorted = ranges.slice().sort((a, b) => b[0] - a[0]);
    for (const [start, end] of sorted) {
      output = output.slice(0, start) + " " + output.slice(end);
    }
    return output;
  }

  // Chat bubbles render plain text, so literal formatting tags such as <b>
  // show up as markup. Convert breaks and strip the small set of inline tags a
  // provider may leak without touching ordinary prose like "2 < 3".
  function stripChatMarkup(text) {
    return asText(text)
      .replace(CHAT_BREAK_TAG, "\n")
      .replace(CHAT_FORMAT_TAG, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Pseudo tool arguments are often emitted as a JavaScript-like object with
  // unquoted keys: {itemId:"plant", action:"place", position:[0,1,2]}. Accept
  // that shape so the call can still be executed through the real MCP tool.
  function parseLooseArgs(rawArgs) {
    const text = asText(rawArgs).trim();
    if (!text) return {};
    const candidates = [text];
    if (!/^[\[{]/.test(text)) candidates.push(`{${text}}`);
    for (const candidate of candidates) {
      const direct = parseLoose(candidate);
      if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;
      const repaired = candidate
        .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, "$1\"$2\":")
        .replace(/'((?:\\.|[^'\\])*)'/g, "\"$1\"");
      if (repaired !== candidate) {
        const parsed = parseLoose(repaired);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    }
    return undefined;
  }

  function extractPseudoToolCalls(rawContent) {
    const source = asText(rawContent);
    if (!source.trim()) return { found: false, actions: [], cleaned: source };
    const kept = [];
    const actions = [];
    let found = false;
    for (const line of source.split(/\r?\n/)) {
      const plain = stripChatMarkup(line).trim();
      if (PSEUDO_TOOL_HEADER.test(plain)) {
        found = true;
        continue;
      }
      const match = plain.match(PSEUDO_TOOL_LINE);
      if (match) {
        const args = parseLooseArgs(match[2]);
        if (args !== undefined) {
          actions.push({ name: match[1].toLowerCase(), args });
          found = true;
          continue;
        }
      }
      kept.push(line);
    }
    return {
      found,
      actions,
      cleaned: tidyPlainText(stripChatMarkup(kept.join("\n"))),
    };
  }

  function looksLikePseudoToolText(value) {
    const source = asText(value);
    if (!source.trim()) return false;
    return source.split(/\r?\n/).some((line) => {
      const plain = stripChatMarkup(line).trim();
      if (!plain) return false;
      if (PSEUDO_TOOL_HEADER.test(plain)) return true;
      const match = plain.match(PSEUDO_TOOL_LINE);
      return Boolean(match && parseLooseArgs(match[2]) !== undefined);
    });
  }

  function tidyPlainText(text) {
    return stripChatMarkup(asText(text))
      .replace(/```(?:json)?\s*```/gi, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function decodeDsmlEntities(value) {
    return asText(value)
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, "\"")
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, "&");
  }

  function readDsmlAttr(attrs, name) {
    const pattern = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i");
    const match = asText(attrs).match(pattern);
    if (!match) return "";
    return decodeDsmlEntities(match[1] ?? match[2] ?? match[3] ?? "");
  }

  function normalizeDsmlValue(raw, attrs) {
    const text = decodeDsmlEntities(raw).trim();
    const stringFlag = readDsmlAttr(attrs, "string").toLowerCase();
    const typeFlag = readDsmlAttr(attrs, "type").toLowerCase();
    if (stringFlag === "true" || typeFlag === "string") return text;
    const parsed = parseLoose(text);
    if (parsed !== undefined) return parsed;
    if (/^true$/i.test(text)) return true;
    if (/^false$/i.test(text)) return false;
    if (/^null$/i.test(text)) return null;
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      const numeric = Number(text);
      if (Number.isFinite(numeric)) return numeric;
    }
    return text;
  }

  function extractDsml(rawContent) {
    const source = asText(rawContent);
    if (!DSML_MARKER.test(source)) return { found: false, actions: [], cleaned: source };
    const actions = [];
    const ranges = [];
    let match;
    DSML_INVOKE.lastIndex = 0;
    while ((match = DSML_INVOKE.exec(source))) {
      const attrs = match[1];
      const body = match[2];
      const name = readDsmlAttr(attrs, "name") || readDsmlAttr(attrs, "function");
      const args = {};
      if (name) {
        let parameter;
        DSML_PARAMETER.lastIndex = 0;
        while ((parameter = DSML_PARAMETER.exec(body))) {
          const parameterName = readDsmlAttr(parameter[1], "name");
          if (!parameterName) continue;
          args[parameterName] = normalizeDsmlValue(parameter[2], parameter[1]);
        }
        if (!Object.keys(args).length) {
          const parsed = parseLoose(body.trim());
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) Object.assign(args, parsed);
        }
        const action = normalizeAction({ name, args });
        if (action) actions.push(action);
      }
      ranges.push([match.index, match.index + match[0].length]);
    }
    DSML_SELF_INVOKE.lastIndex = 0;
    while ((match = DSML_SELF_INVOKE.exec(source))) {
      const name = readDsmlAttr(match[1], "name") || readDsmlAttr(match[1], "function");
      const action = name ? normalizeAction({ name, args: {} }) : null;
      if (action) actions.push(action);
      ranges.push([match.index, match.index + match[0].length]);
    }
    let cleaned = stripRanges(source, ranges).replace(DSML_TAG, " ");
    cleaned = tidyPlainText(cleaned);
    return { found: true, actions, cleaned };
  }

  function analyze(rawContent, depth) {
    const rawSource = asText(rawContent);
    const dsml = extractDsml(rawSource);
    // Pseudo tool text ("tool calls:" + "- decorate_room {...}") is parsed into
    // real actions and removed from the visible text before any other handling.
    const pseudo = extractPseudoToolCalls(dsml.found ? dsml.cleaned : rawSource);
    const source = pseudo.found ? pseudo.cleaned : (dsml.found ? dsml.cleaned : rawSource);
    const { entries } = extractJsonEntries(source);
    const actions = dsml.actions.slice();
    actions.push(...pseudo.actions);
    const metadata = {};
    let replyText = "";
    let sawActionPayload = dsml.actions.length > 0 || pseudo.actions.length > 0;
    const machineRanges = [];

    for (const entry of entries) {
      const value = entry.value;
      const actionCount = actions.length;
      const hadActions = collectActions(value, actions);
      if (hadActions && actions.length > actionCount) sawActionPayload = true;
      const reply = readReply(value);
      if (reply && !replyText) replyText = reply;
      const hadMetadata = readMetadata(value, metadata);
      if (hadActions || reply || hadMetadata) machineRanges.push([entry.start, entry.end]);
    }

    // A reply can itself be double-encoded JSON. Normalize one level down.
    if (replyText && depth < MAX_NESTING && /^\s*[\[{]/.test(replyText)) {
      const nested = analyze(replyText, depth + 1);
      if (nested.actions.length) {
        actions.push(...nested.actions);
        sawActionPayload = true;
      }
      if (nested.replyText) replyText = nested.replyText;
      else if (nested.blocked || nested.sawActionPayload) replyText = "";
      Object.assign(metadata, nested.metadata);
    }

    let plain = stripRanges(source, machineRanges);
    // Fenced blocks that failed strict parsing but clearly contain a control
    // payload must never surface as text.
    plain = plain.replace(/```([a-zA-Z0-9_-]*)\s*\n?([\s\S]*?)```/g, (block, language, body) => {
      const lang = String(language || "").toLowerCase();
      if ((lang === "" || lang === "json") && looksLikeToolPayload(body)) return " ";
      return block;
    });
    plain = tidyPlainText(plain);

    let blocked = false;
    if (dsml.found && !dsml.actions.length) blocked = true;
    if (pseudo.found && !pseudo.actions.length) blocked = true;
    const trimmed = source.trim();
    if (!entries.length && trimmed && /^[\[{]/.test(trimmed)) {
      const recovered = looseReply(trimmed);
      if (recovered) replyText = recovered;
      else blocked = looksLikeToolPayload(trimmed) || /^[\[{]/.test(trimmed);
    }
    if (plain && looksLikeToolPayload(plain)) {
      plain = "";
      blocked = true;
    }

    let text = "";
    if (replyText) text = replyText;
    else if (!sawActionPayload && !blocked) text = plain;
    text = tidyPlainText(text);

    const out = {};
    if (text) out.reply = text;
    if (actions.length) out.actions = actions;
    for (const key of META_KEYS) {
      if (metadata[key] !== undefined) out[key] = metadata[key];
    }

    return {
      text,
      replyText,
      plainText: plain,
      actions,
      hasActions: actions.length > 0,
      sawJson: entries.length > 0,
      sawActionPayload,
      sawDsml: dsml.found,
      pseudoToolText: pseudo.found,
      pseudoToolCalls: pseudo.actions,
      blocked,
      discardedContent: sawActionPayload || blocked,
      metadata,
      out,
    };
  }

  /**
   * Normalizes one model turn.
   *
   * Native tool calls win for execution: their payload is executed and the
   * structured actions are returned. Any *clean* plain text the model returned
   * alongside the tool calls is preserved (sanitized) so the chat turn handler
   * can surface it as a pre-tool heads-up bubble. JSON action payloads,
   * pseudo-tool text, and other machine syntax are still discarded. Otherwise
   * JSON objects/blocks in `rawContent` are classified into actions, a clean
   * reply, and metadata.
   */
  function parseAgentTurnOutput(rawContent, nativeToolCalls, depth = 0) {
    const nativeProvided = Array.isArray(nativeToolCalls) && nativeToolCalls.length > 0;
    const native = normalizeNativeToolCalls(nativeToolCalls);
    if (nativeProvided) {
      const analyzed = analyze(rawContent, depth);
      // `plainText` already has JSON/DSML/pseudo-tool payloads stripped, so any
      // remaining non-empty sentence is clean model prose safe to surface as a
      // pre-tool acknowledgement. Payload-only turns yield an empty plainText.
      const plain = tidyPlainText(analyzed.plainText || "");
      const kept = plain && !analyzed.blocked
        && !looksLikeToolPayload(plain) && !looksLikePseudoToolText(plain)
        ? plain
        : "";
      return {
        text: kept,
        replyText: kept,
        plainText: kept,
        actions: native,
        hasActions: native.length > 0,
        sawJson: analyzed.sawJson,
        sawActionPayload: true,
        pseudoToolText: analyzed.pseudoToolText,
        pseudoToolCalls: [],
        blocked: analyzed.blocked,
        discardedContent: !kept,
        nativeToolCalls: native,
        metadata: analyzed.metadata,
        out: native.length ? { actions: native, ...(kept ? { reply: kept } : {}) } : {},
      };
    }
    return { ...analyze(rawContent, depth), nativeToolCalls: [] };
  }

  /**
   * Last-line-of-defense sanitizer for anything user-facing: chat bubbles,
   * activity-log lines, and the chat header subtitle.
   *
   * - `{"reply": "..."}` becomes `...`
   * - raw action/tool payloads become an empty string
   * - plain natural text passes through unchanged
   */
  function sanitizeUserFacingText(rawContent, depth = 0) {
    const source = asText(rawContent);
    if (!source.trim()) return "";
    if (depth > MAX_NESTING) return "";
    const turn = parseAgentTurnOutput(source, [], depth);
    const text = tidyPlainText(turn.text);
    if (!text || turn.blocked) return "";
    if (turn.sawActionPayload && !turn.replyText) return "";
    if (/^\s*[\[{]/.test(text) && (looksLikeToolPayload(text) || /"[^"]+"\s*:/.test(text))) return "";
    if (looksLikeToolPayload(text)) return "";
    if (looksLikePseudoToolText(text)) return "";
    return text;
  }

  return {
    parseAgentTurnOutput,
    sanitizeUserFacingText,
    normalizeNativeToolCalls,
    looksLikeToolPayload,
    looksLikePseudoToolText,
    extractPseudoToolCalls,
    extractJsonEntries,
    extractDsml,
    stripChatMarkup,
  };
});
