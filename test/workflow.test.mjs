import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { ensureTargetRepo, runGit } from "../src/git-target.js";
import { createLogger } from "../src/logger.js";
import { readJsonIfExists, readJsonLines, writeJson } from "../src/storage.js";
import { runTestSuite } from "../src/test-runner.js";
import {
  buildCycleWorkflow,
  findActiveShift,
  findResumableCycle,
  findUnfinishedCycle,
  listCycleStates,
  resumeCycle,
  runCycle
} from "../src/workflow.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STUB = join(ROOT, "fixtures", "demo-tirion.mjs");
const FLAKY_TESTS = ["cache: starts empty", "date: labels a UTC instant with its UTC calendar date"];
const FIXED_TIME = () => new Date("2026-12-17T22:00:00.000Z");

const gateFetch = (status, conditions = []) => async () => ({
  ok: true,
  json: async () => ({ projectStatus: { status, conditions } })
});

function setupAt(root, { env = {}, configOverrides = {}, sonarFetch = gateFetch("OK", [{ metricKey: "new_coverage", status: "OK" }]) } = {}) {
  const cfg = {
    ...loadConfig({
      NIGHTSHIFT_TARGET_DIR: join(root, "target"),
      NIGHTSHIFT_RUNS_DIR: join(root, "runs"),
      TIRION_BIN: STUB,
      NIGHTSHIFT_KEYLESS: "1",
      SONAR_TOKEN: "test-token",
      SONAR_PROJECT_KEY: "test-project",
      ...env
    }),
    sonarFetch,
    ...configOverrides
  };
  const logDir = join(root, "logs");
  const logger = createLogger(logDir, { echo: false, now: FIXED_TIME });
  return { root, cfg, logDir, logger };
}

function makeSetup(options = {}) {
  return setupAt(mkdtempSync(join(tmpdir(), "ns-workflow-")), options);
}

function writeExecutable(root, name, source) {
  const file = join(root, name);
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

test("one keyless cycle probes, triages, fixes with Tirion, verifies and merges only after gate OK", async () => {
  const { cfg, logger, logDir } = makeSetup();
  const runDir = join(cfg.runsDir, "cycle-001");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-001" });

  assert.equal(result.status, "completed");
  assert.equal(result.outcome.status, "merged");
  assert.match(result.outcome.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(result.outcome.testsFixed, FLAKY_TESTS);
  assert.equal(result.outcome.gateStatus, "OK");

  const state = readJsonIfExists(join(runDir, "state.json"));
  assert.equal(state.status, "completed");
  assert.equal(state.logDir, logDir);
  assert.equal(state.outcome.status, "merged");
  assert.equal(state.steps.length, 8);
  assert.equal(state.input.seeds.length, 3);
  const saved = readJsonIfExists(join(runDir, "checkpoint.json"));
  assert.equal(saved.checkpoint.phase, "finished");
  assert.equal(saved.savedAt, FIXED_TIME().toISOString());

  const triage = readJsonIfExists(join(runDir, "triage.json"));
  assert.deepEqual(triage.flaky, FLAKY_TESTS);
  assert.equal(readJsonIfExists(join(runDir, "verify.json")).ok, true);
  assert.equal(readJsonIfExists(join(runDir, "gate.json")).status, "OK");
  assert.equal(readJsonIfExists(join(runDir, "outcome.json")).status, "merged");
  assert.match(readFileSync(join(runDir, "fix.patch"), "utf8"), /date-label\.js/);
  assert.match(readFileSync(join(runDir, "tirion-prompt.txt"), "utf8"), /cache: starts empty/);
  for (const name of [
    "round-1.json", "round-2.json", "round-3.json",
    "verify-round-1.json", "verify-round-2.json", "verify-round-3.json",
    "attempts.json", "tirion.json", "tirion-prompt.txt", "fix.patch"
  ]) {
    assert.equal(existsSync(join(runDir, name)), true, `missing artifact ${name}`);
  }

  const logText = readFileSync(logger.logFile, "utf8");
  for (const tag of ["[TARGET]", "[CYCLE]", "[STEP]", "[CHECKPOINT]", "[PROBE]", "[SCOUT]", "[TIRION]", "[VERIFY]", "[SONAR]", "[GIT]", "[FINALIZE]", "[WORKFLOW]"]) {
    assert.ok(logText.includes(tag), `log is missing ${tag}`);
  }
  assert.match(logText, /^\[2026-12-17T22:00:00\.000Z\] \[STEP\] started probe_1/m);

  const events = readJsonLines(logger.eventsFile);
  const count = (name) => events.filter((event) => event.event === name).length;
  assert.equal(count("probe.completed"), 3);
  assert.equal(count("triage.recorded"), 1);
  assert.equal(count("tirion.fix.finished"), 1);
  assert.equal(count("verify.finished"), 1);
  assert.equal(count("sonar.gate.finished"), 1);
  assert.equal(count("cycle.finalized"), 1);
  assert.equal(count("cycle.completed"), 1);
  assert.equal(count("workflow.step.started"), 8);
  assert.ok(count("workflow.checkpoint.saved") >= 8);
  assert.equal(events.find((event) => event.event === "cycle.started").mode, "keyless-scripted");
  assert.equal(events.find((event) => event.event === "cycle.finalized").status, "merged");

  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "3");
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  const verified = await runTestSuite({ targetDir: cfg.targetDir, seed: 41, timezone: "Pacific/Kiritimati" });
  assert.equal(verified.failed, 0);
  assert.equal(verified.passed, 5);

  const states = listCycleStates(cfg.runsDir);
  assert.equal(states.length, 1);
  assert.equal(states[0].state.status, "completed");
  assert.equal(findUnfinishedCycle(cfg.runsDir), undefined);
  assert.equal(findResumableCycle(cfg.runsDir), undefined);
  assert.equal(findActiveShift(cfg.runsDir), undefined);

  const secondLogger = createLogger(join(cfg.runsDir, "resume-logs"), { echo: false, now: FIXED_TIME });
  const resumed = await resumeCycle({ cfg, logger: secondLogger, runDir });
  assert.equal(resumed.alreadyCompleted, true);
  assert.equal(resumed.outcome.status, "merged");
});

test("a second cycle on the already-fixed repo reports nothing_to_do and never calls Tirion", async () => {
  const { cfg, logger } = makeSetup();
  await runCycle({ cfg, logger, runDir: join(cfg.runsDir, "cycle-001"), cycleId: "cycle-001" });

  const secondLogger = createLogger(join(cfg.runsDir, "logs-second"), { echo: false, now: FIXED_TIME });
  const result = await runCycle({ cfg, logger: secondLogger, runDir: join(cfg.runsDir, "cycle-002"), cycleId: "cycle-002" });
  assert.equal(result.status, "completed");
  assert.equal(result.outcome.status, "nothing_to_do");

  const events = readJsonLines(secondLogger.eventsFile);
  assert.equal(events.filter((event) => event.event === "tirion.fix.finished").length, 0);
  assert.equal(events.filter((event) => event.event === "verify.finished").length, 0);
  assert.equal(events.filter((event) => event.event === "sonar.gate.finished").length, 0);
  assert.deepEqual(events.find((event) => event.event === "triage.recorded").flaky, []);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "3");
});

test("a missing SONAR_TOKEN fails closed and leaves main unchanged", async () => {
  let fetchCalled = false;
  const { cfg, logger } = makeSetup({
    sonarFetch: async () => { fetchCalled = true; throw new Error("should not be called"); },
    configOverrides: { sonarToken: "" }
  });
  const runDir = join(cfg.runsDir, "cycle-blocked");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-blocked" });

  assert.equal(result.status, "completed");
  assert.equal(result.outcome.status, "blocked_by_quality_gate");
  assert.match(result.outcome.reason, /SONAR_TOKEN is not configured/);
  assert.equal(result.outcome.gateStatus, "blocked");
  assert.equal(fetchCalled, false);
  assert.equal(readJsonIfExists(join(runDir, "gate.json")).status, "blocked");
  assert.equal(existsSync(join(runDir, "fix.patch")), false);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
});

test("a failing SonarQube gate blocks the merge even after verification passed", async () => {
  const { cfg, logger } = makeSetup({
    sonarFetch: gateFetch("ERROR", [{ metricKey: "new_coverage", status: "ERROR", actualValue: "10" }])
  });
  const runDir = join(cfg.runsDir, "cycle-red");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-red" });

  assert.equal(result.outcome.status, "blocked_by_quality_gate");
  assert.match(result.outcome.reason, /quality gate status: ERROR/);
  const gate = readJsonIfExists(join(runDir, "gate.json"));
  assert.equal(gate.status, "ERROR");
  assert.equal(gate.conditions.length, 1);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(existsSync(join(runDir, "fix.patch")), false);
});

test("a failed Tirion run ends as fix_failed and discards the branch", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-workflow-tirion-fail-"));
  const failing = writeExecutable(root, "failing-tirion.mjs", "#!/usr/bin/env node\nconsole.error('tirion refused');\nprocess.exit(7);\n");
  const { cfg, logger } = setupAt(root, { env: { TIRION_BIN: failing } });
  const runDir = join(cfg.runsDir, "cycle-fixfail");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-fixfail" });

  assert.equal(result.outcome.status, "fix_failed");
  assert.match(result.outcome.reason, /code 7/);
  assert.equal(existsSync(join(runDir, "verify.json")), false);
  assert.equal(existsSync(join(runDir, "gate.json")), false);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  const events = readJsonLines(logger.eventsFile);
  assert.equal(events.find((event) => event.event === "tirion.fix.finished").ok, false);
});

test("a Tirion run that changes nothing fails verification and never reaches Sonar", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-workflow-noop-"));
  const noop = writeExecutable(root, "noop-tirion.mjs", "#!/usr/bin/env node\nprocess.stdout.write('no changes made\\n');\n");
  const { cfg, logger } = setupAt(root, { env: { TIRION_BIN: noop } });
  const runDir = join(cfg.runsDir, "cycle-noop");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-noop" });

  assert.equal(result.outcome.status, "verify_failed");
  assert.match(result.outcome.reason, /Tests still failing after fix/);
  assert.match(result.outcome.reason, /cache: starts empty/);
  assert.equal(existsSync(join(runDir, "gate.json")), false);
  const events = readJsonLines(logger.eventsFile);
  assert.equal(events.find((event) => event.event === "verify.finished").ok, false);
  assert.equal(events.filter((event) => event.event === "sonar.gate.finished").length, 0);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
});

test("NIGHTSHIFT_PROBE_ROUNDS changes the workflow shape", async () => {
  const { cfg, logger } = makeSetup({ env: { NIGHTSHIFT_PROBE_ROUNDS: "2" } });
  const runDir = join(cfg.runsDir, "cycle-two");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-two" });

  assert.equal(result.outcome.status, "merged");
  const state = readJsonIfExists(join(runDir, "state.json"));
  assert.deepEqual(state.input.seeds, [17, 41]);
  assert.deepEqual(state.input.timezones, ["UTC", "Pacific/Kiritimati"]);
  assert.equal(state.steps.length, 7);
  assert.equal(readJsonLines(logger.eventsFile).filter((event) => event.event === "probe.completed").length, 2);
});

test("resumeCycle, discovery helpers and workflow validation cover edge cases", async () => {
  const { cfg, logger, logDir } = makeSetup();

  assert.deepEqual(listCycleStates(join(cfg.runsDir, "missing")), []);
  await assert.rejects(() => resumeCycle({ cfg, logger, runDir: join(cfg.runsDir, "nope") }), /No cycle state/);

  const noCheckpointDir = join(cfg.runsDir, "cycle-no-cp");
  writeJson(join(noCheckpointDir, "state.json"), { cycleId: "cycle-no-cp", status: "running", targetDir: cfg.targetDir, logDir, input: {} });
  await assert.rejects(() => resumeCycle({ cfg, logger, runDir: noCheckpointDir }), /No checkpoint/);

  // A process killed after the final checkpoint but before writing state.json is recovered cleanly.
  const finishedDir = join(cfg.runsDir, "cycle-finished");
  writeJson(join(finishedDir, "state.json"), { cycleId: "cycle-finished", status: "running", targetDir: cfg.targetDir, logDir, input: {} });
  writeJson(join(finishedDir, "checkpoint.json"), {
    checkpoint: { phase: "finished", superstep: 7, completedNodeIds: ["final"], nextNodeIds: [], state: { input: {}, nodeOutputs: {} } }
  });
  writeJson(join(finishedDir, "outcome.json"), { status: "merged", commit: "abc123" });
  const recovered = await resumeCycle({ cfg, logger, runDir: finishedDir });
  assert.equal(recovered.alreadyCompleted, true);
  assert.equal(recovered.outcome.commit, "abc123");
  assert.equal(readJsonIfExists(join(finishedDir, "state.json")).status, "completed");

  // Discovery helpers
  const failedDir = join(cfg.runsDir, "nested", "cycle-failed");
  writeJson(join(failedDir, "state.json"), { cycleId: "cycle-failed", status: "failed", targetDir: cfg.targetDir, logDir, input: {} });
  writeJson(join(failedDir, "checkpoint.json"), { checkpoint: { phase: "failed", superstep: 3 } });
  assert.equal(findUnfinishedCycle(cfg.runsDir), undefined);
  assert.equal(findResumableCycle(cfg.runsDir).dir, failedDir);
  writeJson(join(failedDir, "state.json"), { cycleId: "cycle-failed", status: "running", targetDir: cfg.targetDir, logDir, input: {} });
  assert.equal(findUnfinishedCycle(cfg.runsDir).dir, failedDir);

  const shiftDir = join(cfg.runsDir, "shift-running");
  writeJson(join(cfg.runsDir, ".active-shift.json"), { shiftDir });
  writeJson(join(shiftDir, "shift.json"), { shiftId: "shift-running", status: "running", startedAt: "t", endsAt: "e" });
  assert.equal(findActiveShift(cfg.runsDir).state.shiftId, "shift-running");
  writeJson(join(shiftDir, "shift.json"), { shiftId: "shift-running", status: "completed" });
  assert.equal(findActiveShift(cfg.runsDir), undefined);
  writeJson(join(cfg.runsDir, ".active-shift.json"), { shiftDir: join(cfg.runsDir, "gone") });
  assert.equal(findActiveShift(cfg.runsDir), undefined);

  assert.throws(
    () => buildCycleWorkflow({ agents: { scout: {}, fixer: {} }, input: { seeds: [1], timezones: [], targetDir: "/x" } }),
    /same length/
  );
});

function setupPullRequestTarget(root, configOverrides = {}) {
  const ghMarker = join(root, "gh-called.json");
  const ghBin = writeExecutable(
    root,
    "fake-gh.mjs",
    `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ghMarker)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write("https://github.com/example/repo/pull/77\\n");\n`
  );
  const setup = setupAt(root, { configOverrides: { openPullRequest: true, ghBin, ...configOverrides } });
  const bare = join(root, "origin.git");
  runGit(root, ["init", "--bare", "-b", "main", bare]);
  ensureTargetRepo(setup.cfg, { log: () => {}, event: () => {} });
  runGit(setup.cfg.targetDir, ["remote", "add", "origin", bare]);
  return { ...setup, bare, ghMarker };
}

test("PR mode pushes the verified branch and opens a pull request instead of merging into main", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-workflow-pr-"));
  const { cfg, logger, bare, ghMarker } = setupPullRequestTarget(root);
  const runDir = join(cfg.runsDir, "cycle-pr");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-pr" });

  assert.equal(result.status, "completed");
  assert.equal(result.outcome.status, "pr_opened");
  assert.equal(result.outcome.prUrl, "https://github.com/example/repo/pull/77");
  assert.equal(result.outcome.branch, "nightshift/cycle-pr");
  assert.match(result.outcome.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(result.outcome.testsFixed, FLAKY_TESTS);
  assert.equal(result.outcome.gateStatus, "OK");

  // Local main is untouched: baseline commit only, no merge commit, clean tree.
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--merges", "--count", "HEAD"]).stdout, "0");
  assert.equal(runGit(cfg.targetDir, ["log", "-1", "--pretty=%s"]).stdout, "chore: baseline demo service");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  assert.equal(runGit(cfg.targetDir, ["branch", "--list", "nightshift/*"]).stdout.includes("nightshift/cycle-pr"), true);

  // The fix commit lives on the remote branch, and fix.patch was saved.
  const remoteSha = runGit(root, ["--git-dir", bare, "rev-parse", "refs/heads/nightshift/cycle-pr"]).stdout;
  assert.equal(remoteSha, result.outcome.commit);
  assert.match(readFileSync(join(runDir, "fix.patch"), "utf8"), /date-label\.js/);

  const events = readJsonLines(logger.eventsFile);
  const count = (name) => events.filter((event) => event.event === name).length;
  assert.equal(count("git.branch.pushed"), 1);
  assert.equal(count("git.pr.opened"), 1);
  assert.equal(count("git.branch.merged"), 0);
  assert.equal(events.find((event) => event.event === "cycle.finalized").status, "pr_opened");
  assert.equal(JSON.parse(readFileSync(ghMarker, "utf8"))[0], "pr");
});

test("PR mode never pushes or opens a PR when the quality gate or verification fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-workflow-pr-blocked-"));
  const { cfg, logger, bare, ghMarker } = setupPullRequestTarget(root, {
    sonarFetch: gateFetch("ERROR", [{ metricKey: "new_coverage", status: "ERROR", actualValue: "10" }])
  });
  const runDir = join(cfg.runsDir, "cycle-pr-red");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-pr-red" });

  assert.equal(result.outcome.status, "blocked_by_quality_gate");
  assert.equal(existsSync(ghMarker), false);
  assert.equal(existsSync(join(runDir, "fix.patch")), false);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["branch", "--list", "nightshift/*"]).stdout, "");
  assert.equal(runGit(root, ["--git-dir", bare, "rev-parse", "--verify", "refs/heads/nightshift/cycle-pr-red"], { allowFailure: true }).ok, false);
  assert.equal(readJsonLines(logger.eventsFile).filter((event) => event.event === "git.pr.opened").length, 0);
});

test("PR mode reports pr_failed and discards the branch when gh cannot open the PR", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-workflow-pr-failed-"));
  const failingGh = writeExecutable(root, "failing-gh.mjs", "#!/usr/bin/env node\nprocess.stderr.write('gh: not logged in\\n');\nprocess.exit(1);\n");
  const { cfg, logger, bare } = setupPullRequestTarget(root, { ghBin: failingGh });
  const runDir = join(cfg.runsDir, "cycle-pr-fail");
  const result = await runCycle({ cfg, logger, runDir, cycleId: "cycle-pr-fail" });

  assert.equal(result.outcome.status, "pr_failed");
  assert.match(result.outcome.reason, /^gh pr create failed: gh: not logged in/);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  assert.equal(runGit(cfg.targetDir, ["branch", "--list", "nightshift/*"]).stdout, "");
  assert.equal(runGit(root, ["--git-dir", bare, "rev-parse", "--verify", "refs/heads/nightshift/cycle-pr-fail"], { allowFailure: true }).ok, false);
});
