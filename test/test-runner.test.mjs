import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseTestReport, runTestSuite } from "../src/test-runner.js";

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "demo-repo");

test("parseTestReport accepts a valid report and rejects malformed output", () => {
  const ok = parseTestReport(`noise\n{"tests":[{"name":"a","passed":true}],"passed":1,"failed":0}`);
  assert.equal(ok.parsed, true);
  assert.equal(ok.report.tests.length, 1);
  assert.equal(parseTestReport("no json here").parsed, false);
  assert.match(parseTestReport("no json here").error, /no JSON output/);
  assert.equal(parseTestReport('{"passed":1}').parsed, false);
  assert.equal(parseTestReport("{not json}").parsed, false);
});

test("runTestSuite runs the fixture deterministically per seed and timezone", async () => {
  const stable = await runTestSuite({ targetDir: FIXTURE_DIR, seed: 17, timezone: "UTC" });
  assert.equal(stable.ok, true);
  assert.equal(stable.passed, 5);
  assert.equal(stable.failed, 0);
  assert.equal(stable.seed, 17);
  assert.equal(stable.timezone, "UTC");

  const flaky = await runTestSuite({ targetDir: FIXTURE_DIR, seed: 41, timezone: "Pacific/Kiritimati" });
  assert.equal(flaky.ok, true);
  assert.equal(flaky.passed, 3);
  assert.equal(flaky.failed, 2);
  const failedNames = flaky.tests.filter((item) => !item.passed).map((item) => item.name);
  assert.deepEqual(failedNames.sort((a, b) => a.localeCompare(b)), ["cache: starts empty", "date: labels a UTC instant with its UTC calendar date"]);
});

test("runTestSuite reports spawn failures, bad output and timeouts", async () => {
  const missingDir = await runTestSuite({ targetDir: "/definitely/not/a/real/dir", seed: 1, timezone: "UTC" });
  assert.equal(missingDir.ok, false);
  assert.ok(missingDir.error);

  const fakeEmitter = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };

  const badReportChild = fakeEmitter();
  const badReportPromise = runTestSuite({ targetDir: "/", seed: 1, timezone: "UTC", spawnImpl: () => badReportChild });
  badReportChild.stdout.emit("data", "not json");
  badReportChild.stderr.emit("data", "some stderr");
  badReportChild.emit("close", 0, null);
  const badReport = await badReportPromise;
  assert.equal(badReport.ok, false);
  assert.match(badReport.error, /no JSON output/);
  assert.match(badReport.stderrPreview, /some stderr/);

  let killed = false;
  const timeoutChild = fakeEmitter();
  timeoutChild.kill = (signal) => {
    killed = signal === "SIGKILL";
    queueMicrotask(() => timeoutChild.emit("close", null, "SIGKILL"));
  };
  const timeoutPromise = runTestSuite({ targetDir: "/", seed: 1, timezone: "UTC", timeoutMs: 5, spawnImpl: () => timeoutChild });
  const timeout = await timeoutPromise;
  assert.equal(killed, true);
  assert.equal(timeout.ok, false);
  assert.match(timeout.error, /timed out/);

  const errorChild = fakeEmitter();
  const errorPromise = runTestSuite({ targetDir: "/", seed: 1, timezone: "UTC", spawnImpl: () => errorChild });
  errorChild.emit("error", new Error("spawn exploded"));
  const errored = await errorPromise;
  assert.equal(errored.ok, false);
  assert.equal(errored.error, "spawn exploded");

  const syncThrow = await runTestSuite({
    targetDir: "/",
    seed: 1,
    timezone: "UTC",
    spawnImpl: () => { throw new Error("sync spawn failure"); }
  });
  assert.equal(syncThrow.ok, false);
  assert.equal(syncThrow.error, "sync spawn failure");
});
