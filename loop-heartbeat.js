/* ALand loop heartbeat — in-loop <system-reminder> injector.
 *
 * Re-anchors coding-loop behavior mid-run: watches loop state (turn count,
 * tool results, read sizes, repeats, failures, compaction) and injects
 * situation-specific reminders from the editable guidance library
 * (guidance/loop-guidance.json). All guidance text lives in that library;
 * this module only selects, rotates, budgets, and formats it.
 *
 * In the browser it is loaded as a classic script before agent.js and
 * exposed as window.ALandLoopHeartbeat. In Node it is require()-able for
 * tests and the eval harness.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ALandLoopHeartbeat = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TRIGGERS = [
    "task_start",
    "tool_failure",
    "repeated_tool_call",
    "large_read",
    "pre_compaction",
    "idle_or_plan_switch",
    "periodic",
  ];

  const DEFAULT_CONFIG = {
    cadenceTurns: 5,
    maxTokensPerInjection: 300,
    maxOverheadRatio: 0.02,
    largeReadLines: 200,
    largeReadBytes: 8192,
    cleanTurnsForDecay: 3,
    escalateAfter: 2,
    hardAfter: 4,
    userOverlayPath: "guidance/loop-guidance.user.json",
    agentsMdPath: "AGENTS.md",
    escalation: { guidance: "", warning: "WARNING — ", hard: "HARD RULE — " },
    categories: {
      large_file: true,
      loop: true,
      context: true,
      interaction: true,
      situational: true,
    },
  };

  function estimateTokens(text) {
    return Math.max(0, Math.ceil(String(text || "").length / 4));
  }

  function normalizeEntry(raw, index) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    const trigger = String(raw.trigger || "").trim();
    const text = String(raw.text || "").trim();
    if (!id || !text || TRIGGERS.indexOf(trigger) === -1) return null;
    return {
      id,
      trigger,
      text,
      priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 50,
      category: String(raw.category || "situational"),
      oneLine: String(raw.oneLine || "").trim(),
      vars: Array.isArray(raw.vars) ? raw.vars.map(String) : [],
      order: index,
    };
  }

  // Merges the base library with an optional user overlay (same shape).
  // Overlay entries win by id; new ids are appended.
  function loadLibrary(raw, overlay) {
    const source = raw && typeof raw === "object" ? raw : {};
    const config = {
      ...DEFAULT_CONFIG,
      ...(source.config && typeof source.config === "object" ? source.config : {}),
    };
    config.escalation = {
      ...DEFAULT_CONFIG.escalation,
      ...((source.config && source.config.escalation) || {}),
      ...((overlay && overlay.config && overlay.config.escalation) || {}),
    };
    config.categories = {
      ...DEFAULT_CONFIG.categories,
      ...((source.config && source.config.categories) || {}),
      ...((overlay && overlay.config && overlay.config.categories) || {}),
    };
    if (overlay && overlay.config && typeof overlay.config === "object") {
      for (const key of Object.keys(overlay.config)) {
        if (key === "escalation" || key === "categories") continue;
        config[key] = overlay.config[key];
      }
    }
    const byId = new Map();
    (Array.isArray(source.reminders) ? source.reminders : []).forEach((entry, index) => {
      const normalized = normalizeEntry(entry, index);
      if (normalized) byId.set(normalized.id, normalized);
    });
    (overlay && Array.isArray(overlay.reminders) ? overlay.reminders : []).forEach((entry, index) => {
      const normalized = normalizeEntry(entry, 1000 + index);
      if (normalized) byId.set(normalized.id, normalized);
    });
    const preamble = normalizeEntry(
      { ...(source.preamble || {}), trigger: "task_start", id: (source.preamble && source.preamble.id) || "preamble.coding_loop" },
      0,
    );
    return {
      version: Number(source.version) || 1,
      config,
      preamble: preamble || null,
      reminders: Array.from(byId.values()),
    };
  }

  // AGENTS.md-style user hook: bullets under a "## loop-heartbeat" heading
  // become custom periodic reminders.
  function parseAgentsMd(markdown) {
    const lines = String(markdown || "").split(/\r?\n/);
    const reminders = [];
    let inSection = false;
    for (const line of lines) {
      const heading = /^#{1,6}\s+(.*)$/.exec(line.trim());
      if (heading) {
        inSection = /^loop-heartbeat$/i.test(heading[1].trim());
        continue;
      }
      if (!inSection) continue;
      const bullet = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
      if (!bullet) continue;
      const text = bullet[1].trim();
      if (!text) continue;
      reminders.push({
        id: `custom.agents_md.${reminders.length + 1}`,
        trigger: "periodic",
        priority: 55,
        category: "interaction",
        text,
      });
    }
    return { reminders };
  }

  function fillVars(text, vars) {
    return String(text || "").replace(/\{(\w+)\}/g, (match, key) => {
      const value = vars && vars[key];
      return value === undefined || value === null ? "" : String(value);
    });
  }

  function callSignature(name, args) {
    let serialized = "";
    try {
      serialized = JSON.stringify(args || {}, Object.keys(args || {}).sort());
    } catch {
      serialized = String(args || "");
    }
    return `${name}::${serialized}`;
  }

  // Creates a heartbeat injector. Options:
  //   library        result of loadLibrary(...)
  //   tokenCount     function(text) -> tokens (default: chars/4)
  //   now            function() -> ms epoch (default: Date.now)
  //   onInject       function(record) debug sink
  function createInjector(options) {
    const opts = options || {};
    const library = opts.library || loadLibrary({});
    const config = library.config;
    const tokenCount = typeof opts.tokenCount === "function" ? opts.tokenCount : estimateTokens;
    const now = typeof opts.now === "function" ? opts.now : () => Date.now();
    const onInject = typeof opts.onInject === "function" ? opts.onInject : null;

    const state = {
      taskStarted: false,
      turns: 0,
      stepsSinceViolation: 0,
      violationStreak: 0,
      lastReminderId: "",
      lastBeatWasOneLine: false,
      injectedTokens: 0,
      sessionTokens: 0,
      lastCallSignature: "",
      pendingTriggers: new Map(),
      usage: new Map(),
      debug: [],
    };

    function severityForStreak() {
      if (state.violationStreak >= config.hardAfter) return "hard";
      if (state.violationStreak >= config.escalateAfter) return "warning";
      return "guidance";
    }

    function categoryEnabled(entry) {
      return config.categories[entry.category] !== false;
    }

    function poolFor(trigger) {
      return library.reminders
        .filter((entry) => entry.trigger === trigger && categoryEnabled(entry))
        .sort((a, b) => (b.priority - a.priority) || (a.order - b.order));
    }

    // Situation-specific first: entries whose declared template vars are all
    // filled by the current event outrank generic ones. Within that ranking the
    // least-recently-used entry wins, and the reminder injected last time is
    // never chosen again if any alternative exists (acceptance: no identical
    // reminder twice in a row).
    function pickReminder(trigger, vars) {
      const pool = poolFor(trigger);
      if (!pool.length) return null;
      const score = (entry) => (entry.vars.length
        ? entry.vars.filter((key) => vars && vars[key] !== undefined && vars[key] !== "").length
        : 0);
      const sorted = pool.slice().sort((a, b) => {
        const gap = score(b) - score(a);
        if (gap) return gap;
        const used = (state.usage.get(a.id) || 0) - (state.usage.get(b.id) || 0);
        if (used) return used;
        return a.order - b.order;
      });
      for (const entry of sorted) {
        if (entry.id !== state.lastReminderId) return entry;
      }
      const solo = sorted[0];
      if (solo && solo.oneLine && !state.lastBeatWasOneLine) return solo;
      return null;
    }

    function buildMessage(entry, vars, severity, oneLine) {
      const labels = config.escalation || DEFAULT_CONFIG.escalation;
      const label = labels[severity] || "";
      const body = oneLine && entry.oneLine ? entry.oneLine : entry.text;
      const text = `${label}${fillVars(body, vars)}`.trim();
      return {
        id: entry.id,
        trigger: entry.trigger,
        category: entry.category,
        severity,
        text,
        oneLine: Boolean(oneLine),
        tokens: tokenCount(text),
        vars: vars || {},
      };
    }

    function record(message) {
      state.lastReminderId = message.id;
      state.lastBeatWasOneLine = message.oneLine;
      state.usage.set(message.id, (state.usage.get(message.id) || 0) + 1);
      state.injectedTokens += message.tokens;
      state.debug.push({
        ts: now(),
        turn: state.turns,
        trigger: message.trigger,
        reminderId: message.id,
        severity: message.severity,
        tokens: message.tokens,
        text: message.text,
      });
      if (onInject) onInject(state.debug[state.debug.length - 1]);
      return message;
    }

    function maybeEscalateAndBudget(message) {
      // Token cap: fall back to the one-line variant, then trim.
      if (message.tokens > config.maxTokensPerInjection && !message.oneLine) {
        const short = buildMessage(
          library.reminders.find((entry) => entry.id === message.id) || { oneLine: message.text, text: message.text },
          message.vars,
          message.severity,
          true,
        );
        if (short.tokens <= config.maxTokensPerInjection) return short;
      }
      if (message.tokens > config.maxTokensPerInjection) {
        const cut = message.text.slice(0, config.maxTokensPerInjection * 4);
        return { ...message, text: cut, tokens: tokenCount(cut) };
      }
      // Session overhead cap: non-critical beats are dropped once we are over.
      const projected = state.injectedTokens + message.tokens;
      if (state.sessionTokens > 0 && projected / state.sessionTokens > config.maxOverheadRatio
        && message.severity === "guidance" && message.trigger === "periodic") {
        return null;
      }
      return message;
    }

    function flushTrigger(trigger, vars) {
      const entry = pickReminder(trigger, vars);
      if (!entry) return null;
      const severity = trigger === "periodic" || trigger === "task_start"
        ? "guidance"
        : severityForStreak();
      let oneLine = false;
      // Decay: a clean loop gets the one-line form, and every other clean
      // periodic beat is skipped entirely.
      if (trigger === "periodic" && state.stepsSinceViolation >= config.cleanTurnsForDecay) {
        if (state.lastBeatWasOneLine) {
          state.lastBeatWasOneLine = false;
          return null;
        }
        oneLine = true;
      }
      const message = maybeEscalateAndBudget(buildMessage(entry, vars, severity, oneLine));
      if (!message) return null;
      return record(message);
    }

    return {
      config,
      library,

      // Returns the loop preamble injection once per coding task.
      startTask(info) {
        state.taskStarted = true;
        state.turns = 0;
        state.stepsSinceViolation = 0;
        state.violationStreak = 0;
        state.lastReminderId = "";
        state.lastBeatWasOneLine = false;
        state.pendingTriggers.clear();
        if (!library.preamble) return null;
        const message = buildMessage(library.preamble, info || {}, "guidance", false);
        if (message.tokens > config.maxTokensPerInjection) {
          const cut = message.text.slice(0, config.maxTokensPerInjection * 4);
          return record({ ...message, text: cut, tokens: tokenCount(cut) });
        }
        return record(message);
      },

      // Feeds loop observations. Accepted event types:
      //   turn          one model turn elapsed (drives the periodic beat)
      //   tool_call     {name, args}
      //   tool_result   {name, ok, error, lines, bytes, file}
      //   read          {file, lines, bytes}
      //   plan_switch   {plan?}
      //   idle          {}
      //   pre_compaction {}
      //   usage         {tokens} total session tokens seen so far
      observe(event) {
        const ev = event && typeof event === "object" ? event : {};
        switch (ev.type) {
          case "turn": {
            state.turns += 1;
            state.stepsSinceViolation += 1;
            if (state.turns > 0 && state.turns % config.cadenceTurns === 0) {
              state.pendingTriggers.set("periodic", { step: state.turns });
            }
            break;
          }
          case "tool_call": {
            const signature = callSignature(ev.name, ev.args);
            if (signature && signature === state.lastCallSignature) {
              state.pendingTriggers.set("repeated_tool_call", { tool: ev.name || "tool" });
            }
            state.lastCallSignature = signature;
            break;
          }
          case "tool_result": {
            if (ev.ok === false) {
              state.violationStreak += 1;
              state.stepsSinceViolation = 0;
              state.pendingTriggers.set("tool_failure", {
                tool: ev.name || "tool",
                retry: state.violationStreak,
                error: String(ev.error || "").slice(0, 120),
              });
            }
            const lines = Number(ev.lines) || 0;
            const bytes = Number(ev.bytes) || 0;
            if (lines > config.largeReadLines || bytes > config.largeReadBytes) {
              state.pendingTriggers.set("large_read", {
                file: ev.file || ev.name || "file",
                lines,
                bytes,
              });
            }
            break;
          }
          case "read": {
            const lines = Number(ev.lines) || 0;
            const bytes = Number(ev.bytes) || 0;
            if (lines > config.largeReadLines || bytes > config.largeReadBytes) {
              state.pendingTriggers.set("large_read", {
                file: ev.file || "file",
                lines,
                bytes,
              });
            }
            break;
          }
          case "plan_switch": {
            state.pendingTriggers.set("idle_or_plan_switch", { plan: ev.plan || "" });
            break;
          }
          case "idle": {
            state.pendingTriggers.set("idle_or_plan_switch", { plan: "" });
            break;
          }
          case "pre_compaction": {
            state.pendingTriggers.set("pre_compaction", {});
            break;
          }
          case "usage": {
            state.sessionTokens += Math.max(0, Number(ev.tokens) || 0);
            break;
          }
          default:
            break;
        }
      },

      // Selects and returns one pending injection (highest priority trigger
      // first) or null. Priority order favors correction over nudges.
      poll() {
        const order = [
          "pre_compaction",
          "tool_failure",
          "repeated_tool_call",
          "large_read",
          "idle_or_plan_switch",
          "periodic",
        ];
        for (const trigger of order) {
          if (!state.pendingTriggers.has(trigger)) continue;
          const vars = state.pendingTriggers.get(trigger) || {};
          state.pendingTriggers.delete(trigger);
          const message = flushTrigger(trigger, vars);
          if (message) return message;
        }
        return null;
      },

      // Wraps an injection as an out-of-band system-reminder message.
      format(message) {
        if (!message || !message.text) return "";
        return `<system-reminder>\n${message.text}\n</system-reminder>`;
      },

      stats() {
        return {
          turns: state.turns,
          injectedTokens: state.injectedTokens,
          sessionTokens: state.sessionTokens,
          overheadRatio: state.sessionTokens > 0 ? state.injectedTokens / state.sessionTokens : 0,
          injections: state.debug.length,
          violationStreak: state.violationStreak,
          lastReminderId: state.lastReminderId,
        };
      },

      debugLog() {
        return state.debug.slice();
      },
    };
  }

  return {
    TRIGGERS,
    DEFAULT_CONFIG,
    estimateTokens,
    loadLibrary,
    parseAgentsMd,
    createInjector,
    callSignature,
    fillVars,
  };
});
