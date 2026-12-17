import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { readJsonIfExists, readJsonLines, writeJson } from "../src/storage.js";
import { findActiveShift } from "../src/workflow.js";
import { runShift } from "../src/shift.js";

const STUB = new URL("../fixtures/demo-tirion.mjs", import.meta.url).pathname;
const FLAKY_TESTS = ["cache: starts empty", "date: labels a UTC instant with its UTC calendar date"];

const gateFetch = (status = "OK") => async () => ({
  ok: true,
  json: async () => ({ projectStatus: { status, conditions: [{ metricKey: "new_coverage", status }] } })
});

function fakeClock(iso) {
  let current = Date.parse(iso);
  return {
    now: () => new Date(current),
    sleep: async (ms) => { current += ms; },
    currentMs: () => current
  };
}

function makeSetup(root, { env = {}, configOverrides = {}, sonarFetch = gateFetch("OK") } = {}) {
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
  return { cfg };
}

test("runShift runs cycles on schedule until the deadline, merges only with gate OK, and writes the morning report", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-shift-full-"));
  const { cfg } = makeSetup(root);
  const clock = fakeClock("2026-12-17T22:00:00.000Z");

  const result = await runShift({ cfg, hours: 1, intervalMinutes: 20, clock, echo: false, keyless: true });
  assert.equal(result.shiftDir, join(root, "runs", "2026-12-17", "shift-220000"));
  assert.equal(result.state.status, "completed");
  assert.equal(result.state.cyclesCompleted, 3);
  assert.equal(result.state.hours, 1);
  assert.equal(result.state.intervalMinutes, 20);
  assert.equal(result.state.probeRounds, 3);
  assert.equal(result.state.completedAt, "2026-12-17T23:00:00.000Z");

  const events = readJsonLines(join(result.shiftDir, "events.jsonl"));
  const count = (name) => events.filter((event) => event.event === name).length;
  assert.equal(count("shift.started"), 1);
  assert.equal(count("shift.completed"), 1);
  assert.equal(count("cycle.started"), 3);
  assert.equal(count("probe.completed"), 9);
  assert.equal(count("triage.recorded"), 3);
  assert.equal(count("tirion.fix.finished"), 1);
  assert.equal(count("verify.finished"), 1);
  assert.equal(count("sonar.gate.finished"), 1);
  assert.equal(count("morning_report.generated"), 1);
  assert.equal(count("workflow.resumed"), 0);
  assert.deepEqual(
    events.filter((event) => event.event === "cycle.finalized").map((event) => event.status),
    ["merged", "nothing_to_do", "nothing_to_do"]
  );
  assert.equal(events.find((event) => event.event === "shift.started").mode, "keyless-scripted");

  for (const index of [1, 2, 3]) {
    const state = readJsonIfExists(join(result.shiftDir, "cycles", `cycle-00${index}`, "state.json"));
    assert.equal(state.status, "completed");
  }

  const savedShift = readJsonIfExists(join(result.shiftDir, "shift.json"));
  assert.equal(savedShift.status, "completed");
  assert.equal(savedShift.cyclesCompleted, 3);
  const active = readJsonIfExists(join(root, "runs", ".active-shift.json"));
  assert.equal(active.lastShiftDir, result.shiftDir);
  assert.equal(findActiveShift(cfg.runsDir), undefined);

  const report = readFileSync(result.reportPath, "utf8");
  assert.match(report, /\(1h 00m\)/);
  assert.match(report, /\*\*Mode:\*\* keyless scripted dry run/);
  assert.match(report, /Test-suite probes:\*\* 9 round\(s\) across 3 cycle\(s\) — 2 flaky test\(s\) found/);
  assert.match(report, /Flaky tests:\*\* `cache: starts empty`, `date: labels a UTC instant with its UTC calendar date`/);
  assert.match(report, /Tirion fixes:\*\* 1 handed to Tirion, 1 completed/);
  assert.match(report, /SonarQube quality gate:\*\* 1 OK, 0 not OK/);
  assert.match(report, /Merged after passing the gate:\*\* 1/);
  assert.match(report, /Quiet cycles \(no flaky tests\):\*\* 2/);
  assert.match(report, /This was a keyless dry run/);
  assert.match(report, /merged fix after gate passed \(commit `/);
  assert.match(report, /- Nothing — all clear\./);
  assert.equal(report.includes("Resumed after interruption"), false);
  assert.equal(result.reportMarkdown, report);

  const logText = readFileSync(join(result.shiftDir, "nightshift.log"), "utf8");
  assert.match(logText, /^\[2026-12-17T22:00:00\.000Z\] \[SHIFT\] night shift started/m);
  assert.match(logText, /\[SHIFT\] sleeping 20 min until the next check/);
  assert.match(logText, /\[REPORT\] morning report written/);
});

test("a new shift abandons an active shift and runs until its short deadline", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-shift-new-"));
  const { cfg } = makeSetup(root);
  const oldShiftDir = join(cfg.runsDir, "2026-12-17", "shift-old");
  writeJson(join(oldShiftDir, "shift.json"), {
    shiftId: "shift-old",
    status: "running",
    startedAt: "2026-12-17T20:00:00.000Z",
    endsAt: "2026-12-17T23:00:00.000Z"
  });
  writeJson(join(cfg.runsDir, ".active-shift.json"), { shiftDir: oldShiftDir });
  assert.equal(findActiveShift(cfg.runsDir).shiftDir, oldShiftDir);

  const clock = fakeClock("2026-12-18T01:00:00.000Z");
  const result = await runShift({ cfg, hours: 0.1, intervalMinutes: 10, newShift: true, clock, echo: false, keyless: true });

  assert.equal(readJsonIfExists(join(oldShiftDir, "shift.json")).status, "abandoned");
  assert.equal(result.shiftDir, join(cfg.runsDir, "2026-12-18", "shift-010000"));
  assert.equal(result.state.status, "completed");
  assert.equal(result.state.cyclesCompleted, 1);
  assert.equal(result.state.endsAt, "2026-12-18T01:06:00.000Z");
  assert.equal(result.state.completedAt, "2026-12-18T01:06:00.000Z");
  assert.match(result.reportMarkdown, /\(6m\)/);
  assert.match(result.reportMarkdown, /Merged after passing the gate:\*\* 1/);
  const active = readJsonIfExists(join(cfg.runsDir, ".active-shift.json"));
  assert.equal(active.lastShiftDir, result.shiftDir);
});

test("an active shift resumes an interrupted cycle from its checkpoint before starting new cycles", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-shift-resume-"));
  const { cfg } = makeSetup(root);
  const shiftDir = join(cfg.runsDir, "2026-12-17", "shift-220000");
  const cycleDir = join(shiftDir, "cycles", "cycle-001");
  const input = {
    cycleId: "cycle-001",
    targetDir: cfg.targetDir,
    probeRounds: 3,
    seeds: [17, 41, 65],
    timezones: ["UTC", "Pacific/Kiritimati", "America/Los_Angeles"]
  };

  writeJson(join(shiftDir, "shift.json"), {
    shiftId: "shift-2026-12-17-220000",
    shiftDir,
    status: "running",
    startedAt: "2026-12-17T22:00:00.000Z",
    endsAt: "2026-12-17T23:00:00.000Z",
    hours: 1,
    intervalMinutes: 20,
    probeRounds: 3
  });
  writeJson(join(cfg.runsDir, ".active-shift.json"), { shiftDir });

  // Truthful pre-crash event history for cycle-001 (it died just before writing state.json).
  const preCrashEvents = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "deepseek:deepseek-chat", hours: 1, intervalMinutes: 20, probeRounds: 3 },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "cycle-001", cycleIndex: 1, mode: "live", model: "deepseek:deepseek-chat", probeRounds: 3 },
    { ts: "2026-12-17T22:00:02.000Z", event: "probe.completed", cycleId: "cycle-001", ok: true, passed: 5, failed: 0 },
    { ts: "2026-12-17T22:00:03.000Z", event: "probe.completed", cycleId: "cycle-001", ok: true, passed: 3, failed: 2 },
    { ts: "2026-12-17T22:00:04.000Z", event: "probe.completed", cycleId: "cycle-001", ok: true, passed: 5, failed: 0 },
    { ts: "2026-12-17T22:00:05.000Z", event: "triage.recorded", cycleId: "cycle-001", flaky: FLAKY_TESTS, alwaysFailing: [], stable: [] },
    { ts: "2026-12-17T22:00:06.000Z", event: "tirion.fix.finished", cycleId: "cycle-001", ok: true, exitCode: 0 },
    { ts: "2026-12-17T22:00:07.000Z", event: "verify.finished", cycleId: "cycle-001", ok: true, failures: [], roundsRun: 3 },
    { ts: "2026-12-17T22:00:08.000Z", event: "sonar.gate.finished", cycleId: "cycle-001", status: "OK" },
    { ts: "2026-12-17T22:00:09.000Z", event: "cycle.finalized", cycleId: "cycle-001", status: "merged", commit: "deadbeef12340000" }
  ];
  writeFileSync(join(shiftDir, "events.jsonl"), `${preCrashEvents.map((event) => JSON.stringify(event)).join("\n")}\n`);

  writeJson(join(cycleDir, "state.json"), {
    cycleId: "cycle-001",
    cycleIndex: 1,
    runDir: cycleDir,
    logDir: shiftDir,
    targetDir: cfg.targetDir,
    status: "running",
    startedAt: "2026-12-17T22:00:00.000Z",
    input
  });
  writeJson(join(cycleDir, "checkpoint.json"), {
    checkpoint: {
      phase: "finished",
      superstep: 7,
      completedNodeIds: ["input", "probe_1", "probe_2", "probe_3", "scout", "fixer", "finalize", "final"],
      nextNodeIds: [],
      state: { input, nodeOutputs: {} }
    }
  });
  writeJson(join(cycleDir, "outcome.json"), { cycleId: "cycle-001", status: "merged", commit: "deadbeef12340000" });

  const clock = fakeClock("2026-12-17T22:30:00.000Z");
  const result = await runShift({ cfg, hours: 1, intervalMinutes: 20, clock, echo: false, keyless: true });

  assert.equal(result.shiftDir, shiftDir);
  assert.equal(result.state.status, "completed");
  assert.equal(result.state.cyclesCompleted, 3);
  assert.equal(result.state.completedAt, "2026-12-17T23:00:00.000Z");
  assert.equal(readJsonIfExists(join(cycleDir, "state.json")).status, "completed");
  assert.equal(existsSync(join(cycleDir, "cycle-extra")), false);

  const events = readJsonLines(join(shiftDir, "events.jsonl"));
  const count = (name) => events.filter((event) => event.event === name).length;
  assert.equal(count("shift.resumed"), 1);
  assert.equal(count("shift.resumed_cycle"), 1);
  assert.equal(count("cycle.started"), 3); // cycle-001 pre-crash + cycle-002 + cycle-003
  assert.equal(count("probe.completed"), 9); // 3 pre-crash + 3 for cycle-002 + 3 for cycle-003
  assert.deepEqual(
    events.filter((event) => event.event === "cycle.finalized").map((event) => event.status),
    ["merged", "merged", "nothing_to_do"]
  );
  assert.equal(readJsonIfExists(join(shiftDir, "cycles", "cycle-002", "state.json")).status, "completed");
  assert.equal(readJsonIfExists(join(shiftDir, "cycles", "cycle-003", "state.json")).status, "completed");
  assert.equal(readJsonIfExists(join(shiftDir, "cycles", "cycle-002", "outcome.json")).status, "merged");
  assert.equal(readJsonIfExists(join(shiftDir, "cycles", "cycle-003", "outcome.json")).status, "nothing_to_do");

  const logText = readFileSync(join(shiftDir, "nightshift.log"), "utf8");
  assert.match(logText, /resuming shift shift-2026-12-17-220000/);
  assert.match(logText, /found unfinished cycle cycle-001 - resuming from checkpoint before continuing/);
  assert.match(logText, /resumed cycle cycle-001 finished with status completed/);
  assert.match(logText, /starting cycle-002/);

  const report = readFileSync(result.reportPath, "utf8");
  assert.match(report, /\*\*Mode:\*\* live model `deepseek:deepseek-chat`/);
  assert.match(report, /\(1h 00m\)/);
  assert.match(report, /Merged after passing the gate:\*\* 2/);
  assert.match(report, /Quiet cycles \(no flaky tests\):\*\* 1/);
  assert.match(report, /Nothing went wrong during this shift\./);
  assert.equal(report.includes("keyless dry run"), false);
});
