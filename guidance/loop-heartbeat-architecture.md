# Loop Heartbeat & In-Loop Prompt Guidance — Architecture Proposal

Status: proposal for review (implementation follows in `loop-heartbeat.js`,
`guidance/loop-guidance.json`, `tests/loop-heartbeat.test.js`, `eval/heartbeat-eval.js`).

## Problem

Static system prompts decay inside long tool loops. After ~20 turns of tool
output the model re-reads whole files, forgets the plan, skips verification,
repeats failed commands, and dumps raw output into context. A heartbeat is a
cheap, out-of-band `<system-reminder>` re-injected at the moments where drift
actually happens.

## Stack note

The coding loop is `runTaskLoop` in `agent.js` (browser-side JS driving
model → tool calls → observations). The repo has no TypeScript toolchain, so
the module is self-contained vanilla JS in the repo's UMD style
(`tokenizer.js`, `text-guard.js`), `require`-able from `node --test` and
loadable as a classic script in the page. Guidance text lives only in
`guidance/loop-guidance.json` (editable without code changes).

## Components

```
guidance/loop-guidance.json   reminder library + preamble + config (data only)
guidance/loop-guidance.user.json  optional user overlay (merged over defaults)
AGENTS.md                     optional "## loop-heartbeat" bullets → custom reminders
loop-heartbeat.js             injector: detectors, selection, rotation/decay,
                              escalation, token budget, debug log
agent.js (runTaskLoop)        integration: observes loop state, injects reminders
tests/loop-heartbeat.test.js  unit tests (node:test)
eval/heartbeat-eval.js        eval harness: 3 tasks, heartbeat on vs. off
```

## Delivery

Reminders are appended to the model-facing `history` as standalone messages
tagged `<system-reminder>…</system-reminder>` (or concatenated to a tool-result
message). They never enter `state.messages`, so the chat UI never shows them.
Budget: ≤300 tokens per injection, ≤2% of session tokens total.

## Injection triggers

| Trigger            | Detector                                                        |
|--------------------|-----------------------------------------------------------------|
| `periodic`         | every N turns (config `cadenceTurns`, default 5)                |
| `tool_failure`     | a tool result with `ok: false` (command error, patch, tests)    |
| `repeated_tool_call` | same tool + normalized args twice in a row                    |
| `large_read`       | file read >200 lines or >8KB                                    |
| `pre_compaction`   | before context compaction / summary rebuild                     |
| `idle_or_plan_switch` | plan changed or loop went idle / stalled                    |
| `task_start`       | once per coding task → loop preamble (≤150 tokens)              |

## Selection, rotation, decay, escalation

- Situation-specific: the fired trigger picks its reminder pool; never a
  generic "work hard" line.
- Rotation: least-recently-used entry within the pool; the same reminder id is
  never injected twice in a row.
- Decay: if the loop has been clean for `cleanTurnsForDecay` turns (no
  failures, no large reads, no repeats), skip the beat or downshift to the
  `oneLine` variant.
- Escalation: per-category violation streak → guidance → warning → hard rule
  (`warning` / `hard` text variants on the same reminder entry).

## State awareness

The injector consumes loop observations (turn count, tool calls + results,
bytes/lines read, files touched, plan items, error streak) and only ever emits
a reminder matched to the current situation. Every injection is logged to a
debug channel: `{ts, turn, trigger, reminderId, severity, tokens}`.

## Config (`guidance/loop-guidance.json → config`)

`cadenceTurns`, `maxTokensPerInjection`, `maxOverheadRatio`, thresholds for
large reads, `cleanTurnsForDecay`, `escalateAfter`, per-category enable flags,
and the user overlay path. User hook: `guidance/loop-guidance.user.json`
(merged) plus AGENTS.md bullets under `## loop-heartbeat`.

## Eval harness

`node eval/heartbeat-eval.js` runs the same 3 coding tasks (one with a
generated 5k-line source file) with the heartbeat on vs. off through a
deterministic tool-driven loop whose policy reacts to the reminders present in
context. Measures: tokens consumed, full-file reads (>300 lines), targeted
read bytes vs. raw file size, edits-per-fix, retry discipline, plan survival
across compaction, and task completion. Fails (exit 1) if any acceptance
criterion regresses.

## Acceptance criteria mapped to checks

1. Zero full-file reads of files >300 lines — eval, heartbeat-on runs.
2. Large-file task completes with targeted reads <25% of raw content — eval.
3. Heartbeat overhead <2% of session tokens — eval + unit budget tests.
4. No identical reminder twice consecutively — unit test (rotation).
5. Failed command never re-run unchanged — unit test + eval retry metric.
6. After forced compaction the plan survives (persisted state) — eval.
7. All guidance text lives in the editable library — unit test (custom library
   drives all output; no text constants in the module).
