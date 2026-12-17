import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runGit } from "../src/git-target.js";
import { readJsonIfExists, readJsonLines } from "../src/storage.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function runNode(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function startMockSonar() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK" }] } }));
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function findDemoRunDir(runsDir) {
  const dateDirs = readdirSync(runsDir);
  for (const dateDir of dateDirs) {
    const entries = readdirSync(join(runsDir, dateDir));
    const match = entries.find((entry) => entry.startsWith("demo-crash-"));
    if (match) return join(runsDir, dateDir, match);
  }
  return undefined;
}

test("pull-the-plug demo kills mid-fixer, resumes from checkpoint and merges only after a real HTTP gate check", async () => {
  const mock = await startMockSonar();
  try {
    const root = mkdtempSync(join(tmpdir(), "ns-demo-crash-"));
    const runsDir = join(root, "runs");
    const targetDir = join(root, "target");
    const env = {
      ...process.env,
      NIGHTSHIFT_RUNS_DIR: runsDir,
      NIGHTSHIFT_TARGET_DIR: targetDir,
      SONAR_HOST_URL: mock.url,
      SONAR_TOKEN: "test-token",
      SONAR_PROJECT_KEY: "test-project",
      OMEGA_LIVE_MODEL: ""
    };

    const result = await runNode(["scripts/demo-crash.mjs"], env);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /PHASE 1: start a cycle/);
    assert.match(result.stdout, /SIGKILL sent to the cycle process/);
    assert.match(result.stdout, /checkpoint on disk: superstep 4, completed \[input, probe_1, probe_2, probe_3, scout\], next \[fixer\]/);
    assert.match(result.stdout, /the process stopped mid-job: next work is 'fixer' \(step 6 of 8\)/);
    assert.match(result.stdout, /PHASE 2: start it again/);
    assert.match(result.stdout, /probe rounds logged: 3 \(expected 3 - completed probes were not re-run\)/);
    assert.match(result.stdout, /Scout triage calls: 1 \(expected 1 - Scout was not re-run\)/);
    assert.match(result.stdout, /workflow\.resumed events: 1 \(re-entered at superstep 4\)/);
    assert.match(result.stdout, /cycle outcome after resume: merged/);
    assert.match(result.stdout, /PASS: the cycle resumed from its last saved step without repeating completed work/);

    const runDir = findDemoRunDir(runsDir);
    assert.ok(runDir, "demo run directory should exist");
    assert.equal(readJsonIfExists(join(runDir, "hang.marker")).cycleId, readdirSync(join(runDir, "..")).find((name) => name.startsWith("demo-crash-")));
    assert.equal(readJsonIfExists(join(runDir, "state.json")).status, "completed");
    assert.equal(readJsonIfExists(join(runDir, "outcome.json")).status, "merged");
    assert.equal(readJsonIfExists(join(runDir, "checkpoint.json")).checkpoint.phase, "finished");

    const events = readJsonLines(join(runDir, "events.jsonl"));
    const count = (name) => events.filter((event) => event.event === name).length;
    assert.equal(count("probe.completed"), 3);
    assert.equal(count("triage.recorded"), 1);
    assert.equal(count("tirion.fix.finished"), 1);
    assert.equal(count("verify.finished"), 1);
    assert.equal(count("sonar.gate.finished"), 1);
    assert.equal(count("workflow.resumed"), 1);
    assert.equal(count("cycle.finalized"), 1);
    assert.equal(count("cycle.completed"), 1);
    assert.equal(events.find((event) => event.event === "sonar.gate.finished").status, "OK");

    assert.equal(runGit(targetDir, ["rev-list", "--count", "HEAD"]).stdout, "3");
    assert.equal(runGit(targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
    assert.equal(runGit(targetDir, ["status", "--porcelain"]).stdout, "");
  } finally {
    mock.server.close();
  }
});

test("demo-crash --live refuses to start without OMEGA_LIVE_MODEL", async () => {
  const result = await runNode(["scripts/demo-crash.mjs", "--live"], { ...process.env, OMEGA_LIVE_MODEL: "" });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /--live needs OMEGA_LIVE_MODEL/);
});
