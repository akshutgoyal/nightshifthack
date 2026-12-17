import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLogger } from "../src/logger.js";
import { readJsonIfExists, writeJson } from "../src/storage.js";
import { buildFixPrompt, createCycleTools } from "../src/tools.js";

const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix));

function setup(overrides = {}) {
  const root = tempDir("ns-tools-");
  const runDir = join(root, "run");
  const targetDir = join(root, "target");
  mkdirSync(runDir, { recursive: true });
  mkdirSync(targetDir, { recursive: true });
  const logger = createLogger(runDir, { echo: false });
  const cfg = {
    targetDir,
    maxFixAttempts: 2,
    verifyRounds: 2,
    verifySeeds: [106, 131],
    verifyTimezones: ["UTC", "Pacific/Kiritimati"],
    sonarHostUrl: "https://sonar.example.com",
    sonarProjectKey: "proj",
    sonarToken: "tok",
    sonarFetch: async () => ({ ok: true, json: async () => ({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR" }] } }) }),
    ...overrides
  };
  const tools = createCycleTools({ cfg, logger, runDir, cycleId: "cycle-test", branch: "nightshift/cycle-test" });
  return { root, runDir, targetDir, logger, cfg, tools };
}

test("buildFixPrompt includes flaky names, always-failing notes and the safety rules", () => {
  const prompt = buildFixPrompt({
    triage: { flaky: ["a", "b"], alwaysFailing: ["c"] },
    task: "fix them",
    cycleId: "cycle-1"
  });
  assert.match(prompt, /- a\n- b/);
  assert.match(prompt, /failing in every round.*c/);
  assert.match(prompt, /Agent brief: fix them/);
  assert.match(prompt, /Do not delete tests, skip tests, or weaken assertions/);

  const withoutAlways = buildFixPrompt({ triage: { flaky: ["a"], alwaysFailing: [] }, task: "t", cycleId: "c" });
  assert.equal(withoutAlways.includes("failing in every round"), false);
});

test("recordTriage validates against the probe data and persists a valid triage", async () => {
  const { runDir, tools } = setup();
  assert.throws(() => tools.recordTriage.execute({ flaky: [], alwaysFailing: [], stable: [], brief: "x" }), /No probe rounds/);

  writeJson(join(runDir, "round-1.json"), { round: 1, seed: 17, timezone: "UTC", ok: true, passed: 5, failed: 0, tests: [{ name: "a", passed: true }] });
  writeJson(join(runDir, "round-2.json"), { round: 2, seed: 41, timezone: "Pacific/Kiritimati", ok: true, passed: 4, failed: 1, tests: [{ name: "a", passed: false }] });

  assert.throws(
    () => tools.recordTriage.execute({ flaky: [], alwaysFailing: [], stable: ["a"], brief: "x" }),
    /Triage mismatch for flaky/
  );
  assert.throws(
    () => tools.recordTriage.execute({ flaky: ["a"], alwaysFailing: ["a"], stable: [], brief: "x" }),
    /Triage mismatch for alwaysFailing/
  );
  assert.throws(
    () => tools.recordTriage.execute({ flaky: ["a"], alwaysFailing: [], stable: ["a"], brief: "x" }),
    /Triage mismatch for stable/
  );
  assert.throws(
    () => tools.recordTriage.execute({ flaky: ["a"], alwaysFailing: [], stable: [], brief: "   " }),
    /brief must not be empty/
  );

  const recorded = await tools.recordTriage.execute({ flaky: ["a"], alwaysFailing: [], stable: [], brief: "fix a" });
  assert.deepEqual(recorded, { recorded: true, flaky: ["a"], alwaysFailing: [], stable: [] });
  const triage = readJsonIfExists(join(runDir, "triage.json"));
  assert.equal(triage.brief, "fix a");
  assert.equal(triage.rounds.length, 2);
});

test("runTestRound writes a round artifact and logs the probe", async () => {
  const fixtureDir = new URL("../fixtures/demo-repo", import.meta.url).pathname;
  const { runDir, tools } = setup({ targetDir: fixtureDir });
  const record = await tools.runTestRound.execute({ round: 1, seed: 41, timezone: "Pacific/Kiritimati" });
  assert.equal(record.ok, true);
  assert.equal(record.failed, 2);
  assert.equal(readJsonIfExists(join(runDir, "round-1.json")).failed, 2);
});

test("tools fail closed when preconditions are missing or limits are reached", async () => {
  const { runDir, tools } = setup();
  await assert.rejects(() => tools.verifyFix.execute({}), /No triage report/);
  await assert.rejects(() => tools.tirionFix.execute({ task: "x" }), /No flaky tests/);

  writeJson(join(runDir, "triage.json"), { cycleId: "c", flaky: ["a"], alwaysFailing: [], stable: [], brief: "fix a" });
  writeJson(join(runDir, "attempts.json"), { count: 2 });
  await assert.rejects(() => tools.tirionFix.execute({ task: "x" }), /Retry limit reached/);

  writeJson(join(runDir, "triage.json"), { cycleId: "c", flaky: [], alwaysFailing: [], stable: ["a"], brief: "none" });
  await assert.rejects(() => tools.tirionFix.execute({ task: "x" }), /No flaky tests/);

  const outcome = await tools.finalizeCycle.execute({});
  assert.equal(outcome.status, "nothing_to_do");
  assert.equal(readJsonIfExists(join(runDir, "outcome.json")).status, "nothing_to_do");

  rmSync(join(runDir, "triage.json"));
  const noTriage = await tools.finalizeCycle.execute({});
  assert.equal(noTriage.status, "no_triage");
});

test("finalizeCycle refuses to merge when verify or gate artifacts are missing", async () => {
  const { runDir, tools } = setup();
  writeJson(join(runDir, "triage.json"), { cycleId: "c", flaky: ["a"], alwaysFailing: [], stable: [], brief: "fix a" });
  writeJson(join(runDir, "tirion.json"), { ok: true, exitCode: 0 });

  const noVerify = await tools.finalizeCycle.execute({});
  assert.equal(noVerify.status, "verify_failed");
  assert.match(noVerify.reason, /Verification did not run/);

  writeJson(join(runDir, "verify.json"), { ok: false, failures: ["a"] });
  const failedVerify = await tools.finalizeCycle.execute({});
  assert.equal(failedVerify.status, "verify_failed");
  assert.match(failedVerify.reason, /Tests still failing after fix: a/);

  writeJson(join(runDir, "verify.json"), { ok: true, failures: [] });
  const noGate = await tools.finalizeCycle.execute({});
  assert.equal(noGate.status, "blocked_by_quality_gate");
  assert.equal(noGate.gateStatus, "not_checked");

  writeJson(join(runDir, "gate.json"), { status: "ERROR", reason: "gate failed" });
  const errorGate = await tools.finalizeCycle.execute({});
  assert.equal(errorGate.status, "blocked_by_quality_gate");
  assert.match(errorGate.reason, /gate failed/);

  writeJson(join(runDir, "gate.json"), { status: "ERROR" });
  const unnamedGate = await tools.finalizeCycle.execute({});
  assert.match(unnamedGate.reason, /quality gate status: ERROR/);

  writeJson(join(runDir, "tirion.json"), { ok: false, error: "tirion crashed" });
  const fixFailed = await tools.finalizeCycle.execute({});
  assert.equal(fixFailed.status, "fix_failed");
  assert.equal(fixFailed.reason, "tirion crashed");
  writeJson(join(runDir, "tirion.json"), { ok: false });
  const unnamedFix = await tools.finalizeCycle.execute({});
  assert.match(unnamedFix.reason, /did not complete a fix/);
});

test("checkSonarGate writes gate.json and returns the status from the injected fetch", async () => {
  const { runDir, tools } = setup();
  const result = await tools.checkSonarGate.execute({});
  assert.equal(result.status, "ERROR");
  assert.deepEqual(result.conditions, [{ metricKey: "new_coverage", status: "ERROR" }]);
  assert.equal(readJsonIfExists(join(runDir, "gate.json")).status, "ERROR");
});

test("merge failure is reported as merge_failed without throwing", async () => {
  const { runDir, tools } = setup();
  writeJson(join(runDir, "triage.json"), { cycleId: "c", flaky: ["a"], alwaysFailing: [], stable: [], brief: "fix a" });
  writeJson(join(runDir, "tirion.json"), { ok: true, exitCode: 0 });
  writeJson(join(runDir, "verify.json"), { ok: true, failures: [] });
  writeJson(join(runDir, "gate.json"), { status: "OK" });
  writeFileSync(join(runDir, "keep.txt"), "x");
  // targetDir is not a git repo, so mergeVerifiedFix fails and finalize stays fail-closed.
  const outcome = await tools.finalizeCycle.execute({});
  assert.equal(outcome.status, "merge_failed");
  assert.ok(existsSync(join(runDir, "outcome.json")));
});
