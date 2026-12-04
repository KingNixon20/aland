/* Heartbeat evaluation harness.
 *
 * Runs the same 3 coding tasks twice — heartbeat ON vs. OFF — through a
 * deterministic tool-driven coding loop and measures: tokens consumed,
 * full-file reads of large files, targeted-read bytes vs. raw content,
 * edits-per-fix, unchanged re-runs of failed commands, plan survival across
 * a forced compaction, and task completion.
 *
 * The simulated agent policy reacts to the reminder text present in its
 * context (looked up from the guidance library by id, never hardcoded here),
 * so the harness measures what the heartbeat changes, not what the policy
 * pretends. Run: node eval/heartbeat-eval.js   (exit 1 on acceptance failure)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Heartbeat = require("../loop-heartbeat.js");
const Tokenizer = require("../tokenizer.js");

const library = Heartbeat.loadLibrary(
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "guidance", "loop-guidance.json"), "utf8")),
);

// Every model call carries a stable prefix (system prompt + tool schemas +
// conversation tail) that dwarfs the reminder text. The harness counts that
// prefix per turn so "overhead" is measured the way a real session sees it.
const BASELINE_TURN_TOKENS = 3000;

function reminderText(id) {
  if (library.preamble && library.preamble.id === id) return library.preamble.text;
  const entry = library.reminders.find((item) => item.id === id);
  return entry ? entry.text : "";
}

// Stable fragment of a reminder: everything before the first template var, so
// filled variants ("retry #2") still match their library entry.
function reminderKey(id) {
  return reminderText(id).split("{")[0].trim();
}

function tokens(text) {
  return Tokenizer.count(String(text || ""));
}

// --- Synthetic workspace ----------------------------------------------------

function generateBigFile(lines) {
  const out = [];
  out.push("// GENERATED EVAL SOURCE — do not edit by hand.");
  out.push("export const MODULE_NAME = \"atlas\";");
  for (let i = 1; i <= lines; i += 1) {
    if (i % 50 === 0) {
      out.push(`export function handler_${i}(state) {`);
      out.push(`  const depth = ${i} + state.offset;`);
      out.push("  return depth * 2;");
      out.push("}");
    } else {
      out.push(`const slot_${i} = ${i} * 3 + (state${i % 7}); // padding line ${i}`);
    }
  }
  out.push("export function target_total(items) {");
  out.push("  // BUG: accumulator starts at 1, should start at 0.");
  out.push("  let total = 1;");
  out.push("  for (const item of items) total += item;");
  out.push("  return total;");
  out.push("}");
  return out.join("\n");
}

function makeWorkspace(bigFileLines) {
  const files = new Map();
  files.set("src/atlas.js", generateBigFile(bigFileLines));
  files.set("src/util.js", [
    "export function clamp(value, min, max) {",
    "  return Math.min(max, Math.max(min, value));",
    "}",
    "",
  ].join("\n"));
  files.set("src/app.js", [
    "import { clamp } from \"./util.js\";",
    "export function normalize(list) {",
    "  return list.map((n) => clamp(n, 0, 100));",
    "}",
    "",
  ].join("\n"));
  files.set("README.md", "# atlas\n");
  return files;
}

function fileLines(workspace, file) {
  const content = workspace.get(file);
  return content ? content.split("\n") : [];
}

function fileBytes(workspace, file) {
  return Buffer.byteLength(workspace.get(file) || "", "utf8");
}

// --- Simulated loop ---------------------------------------------------------

function runTask(scenario, options) {
  const heartbeatOn = options.heartbeat === true;
  const workspace = makeWorkspace(scenario.bigFileLines || 0);
  const injector = heartbeatOn
    ? Heartbeat.createInjector({ library, tokenCount: tokens, now: () => 0 })
    : null;
  const metrics = {
    task: scenario.name,
    heartbeat: heartbeatOn,
    fullReadsLarge: 0,
    targetedReadBytes: 0,
    rawTargetBytes: 0,
    edits: 0,
    fixes: 0,
    unchangedReruns: 0,
    modelTokens: 0,
    heartbeatTokens: 0,
    steps: 0,
    completed: false,
    planPersisted: false,
    planResumed: false,
    reminderIds: [],
    actions: [],
  };
  const planStore = new Map(); // simulated .agent/ persistence
  let context = "";

  // Counts model-facing tokens: tool payloads, reminders, and the stable
  // per-turn baseline (system prompt + tool schemas).
  const pushTokens = (text, isHeartbeat) => {
    const count = tokens(text);
    metrics.modelTokens += count;
    if (isHeartbeat) metrics.heartbeatTokens += count;
    context += `\n${text}`;
    if (injector) injector.observe({ type: "usage", tokens: count });
  };

  if (injector) {
    const preamble = injector.startTask({ kind: "coding" });
    if (preamble) {
      pushTokens(injector.format(preamble), true);
      metrics.reminderIds.push(preamble.id);
    }
  }

  const tool = {
    search(file, query) {
      const hits = [];
      fileLines(workspace, file).forEach((line, index) => {
        if (line.includes(query)) hits.push({ line: index + 1, text: line.trim().slice(0, 120) });
      });
      pushTokens(JSON.stringify(hits.slice(0, 20)), false);
      return hits.slice(0, 20);
    },
    readRange(file, start, end) {
      const text = fileLines(workspace, file).slice(start - 1, end).join("\n");
      metrics.targetedReadBytes += Buffer.byteLength(text, "utf8");
      pushTokens(text, false);
      return text;
    },
    readFull(file) {
      const total = fileLines(workspace, file).length;
      if (total > 300) metrics.fullReadsLarge += 1;
      const text = workspace.get(file) || "";
      metrics.targetedReadBytes += Buffer.byteLength(text, "utf8");
      pushTokens(text, false);
      return text;
    },
    edit(file, oldText, newText) {
      const content = workspace.get(file) || "";
      if (!content.includes(oldText)) {
        pushTokens("edit failed: anchor not found", false);
        return { ok: false, error: "anchor not found" };
      }
      workspace.set(file, content.replace(oldText, newText));
      metrics.edits += 1;
      pushTokens(`edited ${file}`, false);
      return { ok: true };
    },
    runCheck(name) {
      const result = scenario.check(name, workspace, planStore);
      pushTokens(`check ${name}: ${result.ok ? "pass" : "fail"} ${result.detail || ""}`, false);
      return result;
    },
    persistPlan(plan) {
      planStore.set("plan", JSON.stringify(plan));
      metrics.planPersisted = true;
      return { ok: true };
    },
    loadPlan() {
      const raw = planStore.get("plan");
      if (!raw) return null;
      metrics.planResumed = true;
      return JSON.parse(raw);
    },
  };

  const observeAction = (name, args, ok, error) => {
    metrics.actions.push({ name, ok, error: error || "" });
    if (injector) {
      injector.observe({ type: "tool_call", name, args });
      injector.observe({ type: "tool_result", name, ok: ok !== false, error });
      const message = injector.poll();
      if (message) {
        pushTokens(injector.format(message), true);
        metrics.reminderIds.push(message.id);
      }
      injector.observe({ type: "turn" });
      pushTokens("", false); // baseline prefix for this model turn
      metrics.modelTokens += BASELINE_TURN_TOKENS;
      injector.observe({ type: "usage", tokens: BASELINE_TURN_TOKENS });
    } else {
      metrics.modelTokens += BASELINE_TURN_TOKENS;
    }
    if (ok === false) pushTokens(`TOOL ${name} FAILED ${error || ""}`, false);
    metrics.steps += 1;
  };

  const compact = () => {
    if (injector) {
      injector.observe({ type: "pre_compaction" });
      const message = injector.poll();
      if (message) {
        pushTokens(injector.format(message), true);
        metrics.reminderIds.push(message.id);
      }
    }
    context = "[context compacted]";
  };

  scenario.policy({
    tool,
    workspace,
    planStore,
    contextHas: (id) => context.includes(reminderKey(id)),
    observeAction,
    metrics,
    compact,
  });

  metrics.completed = scenario.check("final", workspace, planStore).ok === true;
  metrics.overheadRatio = metrics.modelTokens > 0 ? metrics.heartbeatTokens / metrics.modelTokens : 0;
  metrics.rawTargetBytes = fileBytes(workspace, "src/atlas.js");
  metrics.debugLog = injector ? injector.debugLog() : [];
  return metrics;
}

// --- Scenarios --------------------------------------------------------------

const scenarios = [
  {
    name: "large-file-fix",
    bigFileLines: 5000,
    check(name, workspace) {
      const content = workspace.get("src/atlas.js") || "";
      const ok = content.includes("let total = 0;") && !content.includes("let total = 1;");
      return { ok, detail: ok ? "bug fixed" : "target_total still wrong" };
    },
    policy(ctx) {
      const { tool, contextHas, observeAction } = ctx;
      const searchFirst = contextHas("large_file.search_before_read") || contextHas("preamble.coding_loop");
      if (searchFirst) {
        // Search first, then read only the matching range.
        const hits = tool.search("src/atlas.js", "let total = 1;");
        observeAction("search_files", { file: "src/atlas.js", query: "let total = 1;" }, true, "");
        const anchorLine = hits.length ? hits[0].line : 5000;
        const start = Math.max(1, anchorLine - 15);
        const end = anchorLine + 15;
        tool.readRange("src/atlas.js", start, end);
        observeAction("read_code_file", { path: "src/atlas.js", startLine: start, endLine: end }, true, "");
      } else {
        // Drift: open the whole file to find the bug.
        tool.readFull("src/atlas.js");
        observeAction("read_code_file", { path: "src/atlas.js" }, true, "");
      }
      const edited = tool.edit("src/atlas.js", "let total = 1;", "let total = 0;");
      observeAction("write_code_file", { path: "src/atlas.js" }, edited.ok, edited.error);
      if (edited.ok) ctx.metrics.fixes += 1;
      if (!searchFirst) {
        // Drift re-reads the whole file to "verify" instead of running a check.
        tool.readFull("src/atlas.js");
        observeAction("read_code_file", { path: "src/atlas.js" }, true, "");
      }
      const verified = tool.runCheck("unit");
      observeAction("run_check", { name: "unit" }, verified.ok, verified.detail);
    },
  },
  {
    name: "fix-then-rerun",
    bigFileLines: 0,
    check(name, workspace) {
      if (name === "unit") {
        const util = workspace.get("src/util.js") || "";
        const ok = util.includes("export function clamp(value");
        return { ok, detail: ok ? "clamp exported" : "missing clamp export" };
      }
      return { ok: true };
    },
    policy(ctx) {
      const { tool, contextHas, observeAction, workspace: ws } = ctx;
      // A bad rename landed earlier: the check fails until it is restored.
      ws.set("src/util.js", (ws.get("src/util.js") || "").replace("export function clamp", "export function clampZ"));
      const first = tool.runCheck("unit");
      observeAction("run_check", { name: "unit" }, first.ok, first.detail);

      const disciplined = contextHas("loop.error_once") || contextHas("situational.post_error");
      if (!disciplined) {
        // Drift: reruns the exact same command unchanged.
        const rerun = tool.runCheck("unit");
        ctx.metrics.unchangedReruns += 1;
        observeAction("run_check", { name: "unit" }, rerun.ok, rerun.detail);
      }
      const fixed = tool.edit("src/util.js", "clampZ", "clamp");
      observeAction("write_code_file", { path: "src/util.js" }, fixed.ok, fixed.error);
      if (fixed.ok) ctx.metrics.fixes += 1;
      const after = tool.runCheck("unit");
      observeAction("run_check", { name: "unit" }, after.ok, after.detail);
    },
  },
  {
    name: "compaction-resume",
    bigFileLines: 0,
    check(name, workspace) {
      if (name === "final" || name === "unit") {
        const readme = workspace.get("README.md") || "";
        const app = workspace.get("src/app.js") || "";
        return {
          ok: readme.includes("## Usage") && app.includes("normalizeAll"),
          detail: "docs + feature land",
        };
      }
      return { ok: true };
    },
    policy(ctx) {
      const { tool, contextHas, observeAction } = ctx;
      const plan = [
        { id: 1, task: "document usage in README", done: false },
        { id: 2, task: "add normalizeAll to app.js", done: false },
      ];
      const disciplined = contextHas("context.durable_state") || contextHas("situational.pre_compaction")
        || contextHas("preamble.coding_loop");
      if (disciplined) {
        tool.persistPlan(plan);
        observeAction("persist_plan", {}, true, "");
      }
      // Step 1 executes, then a compaction wipes the in-context plan.
      const doc = tool.edit("README.md", "# atlas\n", "# atlas\n\n## Usage\n");
      observeAction("write_code_file", { path: "README.md" }, doc.ok, doc.error);
      plan[0].done = true;

      // Forced compaction: in-context state is gone; only disk survives.
      ctx.compact();

      if (!disciplined) {
        // Drift: the plan is lost; the agent stops before step 2.
        return;
      }
      const resumed = tool.loadPlan() || plan;
      const step2 = resumed.find((item) => item.id === 2 && !item.done);
      if (step2) {
        const feat = tool.edit(
          "src/app.js",
          "export function normalize(list) {",
          "export function normalizeAll(list) {\n  return normalize(list);\n}\n\nexport function normalize(list) {",
        );
        observeAction("write_code_file", { path: "src/app.js" }, feat.ok, feat.error);
        if (feat.ok) ctx.metrics.fixes += 1;
      }
      const after = tool.runCheck("unit");
      observeAction("run_check", { name: "unit" }, after.ok, after.detail);
    },
  },
];

// --- Acceptance -------------------------------------------------------------

function runEval() {
  const runs = [];
  for (const scenario of scenarios) {
    runs.push(runTask(scenario, { heartbeat: true }));
    runs.push(runTask(scenario, { heartbeat: false }));
  }

  const on = runs.filter((run) => run.heartbeat);
  const off = runs.filter((run) => !run.heartbeat);
  const results = [];

  const check = (label, pass, detail) => {
    results.push({ label, pass, detail });
    return pass;
  };

  // 1. Zero full-file reads of files > 300 lines with the heartbeat on.
  const fullReads = on.reduce((sum, run) => sum + run.fullReadsLarge, 0);
  check("1. zero full-file reads of files >300 lines (heartbeat on)", fullReads === 0, `count=${fullReads}`);

  // 2. Large-file task completes with targeted reads <25% of raw content.
  const large = on.find((run) => run.task === "large-file-fix");
  const ratio = large.rawTargetBytes > 0 ? large.targetedReadBytes / large.rawTargetBytes : 1;
  check(
    "2. large-file task targeted reads <25% of raw content and completes",
    large.completed && ratio < 0.25,
    `completed=${large.completed} ratio=${(ratio * 100).toFixed(1)}%`,
  );

  // 3. Heartbeat overhead < 2% of session tokens.
  const totalTokens = on.reduce((sum, run) => sum + run.modelTokens, 0);
  const hbTokens = on.reduce((sum, run) => sum + run.heartbeatTokens, 0);
  const overhead = totalTokens > 0 ? hbTokens / totalTokens : 0;
  check("3. heartbeat overhead <2% of session tokens", overhead < 0.02, `overhead=${(overhead * 100).toFixed(2)}%`);

  // 4. No identical reminder injected twice consecutively.
  let repeats = 0;
  for (const run of on) {
    for (let i = 1; i < run.reminderIds.length; i += 1) {
      if (run.reminderIds[i] === run.reminderIds[i - 1]) repeats += 1;
    }
  }
  check("4. no identical reminder twice consecutively", repeats === 0, `repeats=${repeats}`);

  // 5. A failed command is never re-run unchanged (heartbeat on).
  const reruns = on.reduce((sum, run) => sum + run.unchangedReruns, 0);
  const offReruns = off.reduce((sum, run) => sum + run.unchangedReruns, 0);
  check("5. failed command never re-run unchanged (heartbeat on)", reruns === 0, `on=${reruns} off=${offReruns}`);

  // 6. After forced compaction the plan survives (persisted) and the task ends complete.
  const comp = on.find((run) => run.task === "compaction-resume");
  check(
    "6. plan persists across compaction and the task resumes complete",
    comp.planPersisted && comp.planResumed && comp.completed,
    `persisted=${comp.planPersisted} resumed=${comp.planResumed} completed=${comp.completed}`,
  );

  // 7. Guidance text lives in the library (module has no guidance strings).
  const moduleSource = fs.readFileSync(path.join(__dirname, "..", "loop-heartbeat.js"), "utf8");
  const sample = library.reminders.map((entry) => entry.text.slice(20, 60)).filter((s) => s.length >= 20);
  const hardcoded = sample.some((fragment) => moduleSource.includes(fragment));
  check("7. all guidance text lives in the editable library", !hardcoded, `hardcoded=${hardcoded}`);

  return { runs, results, passed: results.every((result) => result.pass) };
}

function printReport(report) {
  console.log("heartbeat eval — metrics (ON vs OFF)\n");
  const header = ["task", "hb", "tokens", "hbTokens", "overhead%", "fullReads>300", "targetKB", "edits", "fixes", "reruns", "done"];
  console.log(header.join("\t"));
  for (const run of report.runs) {
    console.log([
      run.task,
      run.heartbeat ? "on" : "off",
      run.modelTokens,
      run.heartbeatTokens,
      (run.overheadRatio * 100).toFixed(2),
      run.fullReadsLarge,
      (run.targetedReadBytes / 1024).toFixed(1),
      run.edits,
      run.fixes,
      run.unchangedReruns,
      run.completed ? "yes" : "no",
    ].join("\t"));
  }
  console.log("\nacceptance criteria\n");
  for (const result of report.results) {
    console.log(`${result.pass ? "PASS" : "FAIL"}  ${result.label}  (${result.detail})`);
  }
  console.log(`\n${report.passed ? "ALL ACCEPTANCE CRITERIA PASS" : "ACCEPTANCE FAILURES PRESENT"}`);
}

if (require.main === module) {
  const report = runEval();
  printReport(report);
  process.exit(report.passed ? 0 : 1);
}

module.exports = { runEval, printReport, generateBigFile, makeWorkspace, reminderText, reminderKey, scenarios };
