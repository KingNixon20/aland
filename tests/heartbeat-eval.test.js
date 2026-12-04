const test = require("node:test");
const assert = require("node:assert/strict");
const { runEval } = require("../eval/heartbeat-eval.js");

test("heartbeat eval passes every acceptance criterion", () => {
  const report = runEval();
  const failures = report.results.filter((result) => !result.pass);
  assert.deepEqual(
    failures.map((result) => `${result.label} (${result.detail})`),
    [],
    "all acceptance criteria must pass",
  );
  assert.ok(report.passed);

  const on = report.runs.filter((run) => run.heartbeat);
  assert.ok(on.length >= 3, "three tasks run with the heartbeat on");
  for (const run of on) {
    assert.equal(run.fullReadsLarge, 0, `${run.task}: no full-file reads of files >300 lines`);
    assert.ok(run.overheadRatio < 0.02, `${run.task}: overhead under 2%`);
  }
});
