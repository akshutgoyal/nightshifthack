import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkLiveModel,
  checkNodeVersion,
  checkOmegaPackages,
  checkRepoRemote,
  checkSixHourRun,
  checkSonarGate,
  checkTargetRepo,
  checkTirion,
  findLiveSixHourShift,
  formatPreflight,
  runPreflight
} from "../src/preflight.js";
import { writeJson } from "../src/storage.js";

const gateFetch = (status = "OK", conditions = []) => async () => ({
  ok: true,
  json: async () => ({ projectStatus: { status, conditions } })
});

function makeRoot({ packages = true, targetInit = false, shift = "live6h", remoteOk = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ns-preflight-"));
  if (packages) {
    for (const name of ["omega-core", "omega-sdk", "omega-memory"]) {
      const dir = join(root, "node_modules", "@future-agi", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), "{}");
    }
  }
  const cfg = {
    projectRoot: root,
    runsDir: join(root, "runs"),
    targetDir: join(root, "target"),
    tirionBin: "tirion",
    sonarHostUrl: "https://sonar.example.com",
    sonarProjectKey: "proj_key",
    sonarToken: "sonar-token",
    keyless: false
  };
  if (targetInit) mkdirSync(join(cfg.targetDir, ".git"), { recursive: true });

  if (shift) {
    const shiftDir = join(cfg.runsDir, "2026-12-17", "shift-220000");
    const startedAt = "2026-12-17T22:00:00.000Z";
    const completedAt = shift === "live6h" || shift === "keyless6h" ? "2026-12-18T04:00:00.000Z" : "2026-12-18T02:00:00.000Z";
    writeJson(join(shiftDir, "shift.json"), {
      shiftId: "shift-test",
      status: shift === "running" ? "running" : "completed",
      hours: 6,
      startedAt,
      completedAt
    });
    writeFileSync(
      join(shiftDir, "events.jsonl"),
      `${JSON.stringify({ ts: startedAt, event: "shift.started", mode: shift === "keyless6h" ? "keyless-scripted" : "deepseek:deepseek-chat" })}\n`
    );
  }
  const env = { OMEGA_LIVE_MODEL: "google:gemini-3.5-flash", GEMINI_API_KEY: "test-key" };
  return { root, cfg, env, remoteOk };
}

function fakeExec({
  versionOk = true,
  authOk = true,
  authStdout = "provider status source\nccgoat ✓ ok stored (User) ccgoat User\n",
  remoteOk = true,
  remoteUrl = "https://github.com/example/nightshifthack.git"
} = {}) {
  return (bin, args) => {
    if (bin === "tirion" && args[0] === "--version") {
      return versionOk ? { status: 0, stdout: "tirion 0.5.0.983\n", stderr: "" } : { status: 1, stdout: "", stderr: "boom" };
    }
    if (bin === "tirion" && args[0] === "auth" && args[1] === "status") {
      return authOk ? { status: 0, stdout: authStdout, stderr: "" } : { status: 2, stdout: "", stderr: "auth failed" };
    }
    if (bin === "git" && args.includes("remote") && args.includes("get-url")) {
      return remoteOk ? { status: 0, stdout: `${remoteUrl}\n`, stderr: "" } : { status: 128, stdout: "", stderr: "no origin" };
    }
    return { status: 1, stdout: "", stderr: `unexpected ${bin} ${args.join(" ")}` };
  };
}

test("runPreflight passes when every requirement is satisfied", async () => {
  const { cfg, env } = makeRoot({ targetInit: true });
  let fetchedUrl;
  const fetchImpl = async (url) => {
    fetchedUrl = url;
    return { ok: true, json: async () => ({ projectStatus: { status: "OK", conditions: [] } }) };
  };
  const result = await runPreflight({
    cfg,
    env,
    exec: fakeExec(),
    fetchImpl,
    nodeVersion: "v26.15.0",
    generatedAt: "2026-12-18T05:00:00.000Z"
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.summary, { pass: 8, warn: 0, fail: 0 });
  assert.deepEqual(result.checks.map((item) => item.id), [
    "node", "packages", "live_model", "tirion", "sonar_gate", "target_repo", "repo_publish", "six_hour_run"
  ]);
  assert.equal(result.generatedAt, "2026-12-18T05:00:00.000Z");
  assert.equal(fetchedUrl.searchParams.get("projectKey"), "proj_key");
  assert.match(result.checks.find((item) => item.id === "node").detail, /v26\.15\.0/);
  assert.match(result.checks.find((item) => item.id === "tirion").detail, /tirion 0\.5\.0\.983.*ccgoat/);
  assert.match(result.checks.find((item) => item.id === "repo_publish").detail, /github\.com\/example\/nightshifthack/);
  assert.match(result.checks.find((item) => item.id === "six_hour_run").detail, /6h 00m, live model/);

  const text = formatPreflight(result);
  assert.match(text, /Night Shift preflight — READY \(8 pass, 0 warn, 0 fail\)/);
  assert.match(text, /✅ Node\.js version: v26\.15\.0/);
  assert.match(text, /All required checks passed/);
});

test("individual checks report precise failures and warnings", async () => {
  const { cfg, env, root } = makeRoot({ packages: false, shift: null });
  assert.equal(checkNodeVersion("20.5.0").status, "fail");
  assert.match(checkNodeVersion("20.5.0").detail, /older than 22\.18/);
  assert.match(checkNodeVersion("22.18.0").detail, /needs >= 22\.18/);
  assert.equal(checkNodeVersion("22.17.9").status, "fail");
  assert.equal(checkNodeVersion("22.18.0").status, "pass");

  assert.equal(checkOmegaPackages(cfg).status, "fail");
  assert.match(checkOmegaPackages(cfg).detail, /omega-core/);

  assert.equal(checkLiveModel({ cfg, env: {} }).status, "fail");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "model-without-vendor" } }).status, "fail");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "openai-compatible:m" } }).status, "fail");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "openai-compatible:m", OMEGA_LIVE_BASE_URL: "http://localhost:11434/v1" } }).status, "pass");
  assert.match(
    checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "openai-compatible:m", OMEGA_LIVE_BASE_URL: "http://localhost:11434/v1", OMEGA_LIVE_API_KEY: "k" } }).detail,
    /http:\/\/localhost:11434\/v1$/
  );
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "openai:gpt-4o-mini" } }).status, "fail");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "openai:gpt-4o-mini", OPENAI_API_KEY: "k" } }).status, "pass");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "vertex:gemini-3.5-flash" } }).status, "fail");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "vertex:gemini-3.5-flash", OMEGA_VERTEX_CREDS: "/key.json" } }).status, "pass");
  assert.equal(checkLiveModel({ cfg, env: { OMEGA_LIVE_MODEL: "mystery:model" } }).status, "warn");
  assert.equal(checkLiveModel({ cfg: { ...cfg, keyless: true }, env }).status, "warn");
  assert.equal(checkLiveModel({ cfg, env: { ...env, NIGHTSHIFT_KEYLESS: "1" } }).status, "warn");

  assert.equal(checkTirion({ cfg, exec: fakeExec({ versionOk: false }) }).status, "fail");
  assert.equal(checkTirion({ cfg, exec: fakeExec({ authOk: false }) }).status, "fail");
  assert.equal(checkTirion({ cfg, exec: fakeExec({ authStdout: "provider status\nopenai − not configured\n" }) }).status, "fail");
  const tirionPass = checkTirion({
    cfg,
    exec: fakeExec({ authStdout: "provider status\nccgoat ✓ ok stored (User)\nother ✓ ok stored (User)\nccgoat ✓ ok\n" })
  });
  assert.equal(tirionPass.status, "pass");
  assert.match(tirionPass.detail, /authenticated provider\(s\): ccgoat, other/);

  assert.equal((await checkSonarGate({ cfg: { ...cfg, sonarToken: "" }, fetchImpl: gateFetch("OK") })).status, "fail");
  assert.equal((await checkSonarGate({ cfg: { ...cfg, sonarProjectKey: "" }, fetchImpl: gateFetch("OK") })).status, "fail");
  assert.equal((await checkSonarGate({ cfg, fetchImpl: gateFetch("OK") })).status, "pass");
  const gateError = await checkSonarGate({ cfg, fetchImpl: gateFetch("ERROR") });
  assert.equal(gateError.status, "fail");
  assert.match(gateError.detail, /quality gate status is ERROR/);
  const gateBlocked = await checkSonarGate({ cfg, fetchImpl: gateFetch("blocked") });
  assert.equal(gateBlocked.status, "fail");

  assert.equal(checkRepoRemote({ cfg, exec: fakeExec({ remoteOk: false }) }).status, "fail");
  assert.equal(checkRepoRemote({ cfg, exec: fakeExec() }).status, "pass");
  const sanitized = checkRepoRemote({ cfg, exec: fakeExec({ remoteUrl: "https://user:secret@github.com/example/repo.git" }) });
  assert.equal(sanitized.detail.includes("secret"), false);
  assert.match(sanitized.detail, /github\.com\/example\/repo\.git/);

  assert.equal(checkTargetRepo(cfg).status, "warn");
  mkdirSync(join(cfg.targetDir, ".git"), { recursive: true });
  assert.equal(checkTargetRepo(cfg).status, "pass");
  assert.equal(root.length > 0, true);
});

test("the six-hour live shift requirement only passes completed live shifts of 6h+", () => {
  const empty = makeRoot({ shift: null });
  assert.equal(findLiveSixHourShift(empty.cfg.runsDir), undefined);
  const emptyCheck = checkSixHourRun(empty.cfg);
  assert.equal(emptyCheck.status, "fail");
  assert.match(emptyCheck.detail, /no completed live shift/);

  const short = makeRoot({ shift: "short" });
  assert.equal(findLiveSixHourShift(short.cfg.runsDir), undefined);
  assert.equal(checkSixHourRun(short.cfg).status, "fail");
  assert.match(checkSixHourRun(short.cfg).detail, /1 shift folder\(s\) exist/);

  const keyless = makeRoot({ shift: "keyless6h" });
  assert.equal(findLiveSixHourShift(keyless.cfg.runsDir), undefined);
  assert.equal(checkSixHourRun(keyless.cfg).status, "fail");

  const running = makeRoot({ shift: "running" });
  assert.equal(findLiveSixHourShift(running.cfg.runsDir), undefined);

  const live = makeRoot({ shift: "live6h" });
  const found = findLiveSixHourShift(live.cfg.runsDir);
  assert.ok(found);
  assert.equal(found.durationMs, 6 * 3_600_000);
  const pass = checkSixHourRun(live.cfg);
  assert.equal(pass.status, "pass");
  assert.match(pass.detail, /6h 00m, live model/);

  // Fallback: a resumed shift without shift.started but with a live cycle.started event counts as live.
  const resumed = makeRoot({ shift: null });
  const shiftDir = join(resumed.cfg.runsDir, "2026-12-17", "shift-resumed");
  writeJson(join(shiftDir, "shift.json"), {
    status: "completed",
    startedAt: "2026-12-17T22:00:00.000Z",
    completedAt: "2026-12-18T04:30:00.000Z"
  });
  writeFileSync(join(shiftDir, "events.jsonl"), `${JSON.stringify({ ts: "t", event: "cycle.started", mode: "live", cycleId: "c1" })}\n`);
  assert.equal(findLiveSixHourShift(resumed.cfg.runsDir).durationMs, 6.5 * 3_600_000);
});

test("runPreflight aggregates failures and formats next steps", async () => {
  const root = mkdtempSync(join(tmpdir(), "ns-preflight-bad-"));
  const cfg = {
    projectRoot: root,
    runsDir: join(root, "runs"),
    targetDir: join(root, "target"),
    tirionBin: "tirion",
    sonarHostUrl: "https://sonar.example.com",
    sonarProjectKey: "proj_key",
    sonarToken: "",
    keyless: false
  };
  const result = await runPreflight({
    cfg,
    env: {},
    exec: fakeExec({ authOk: false, remoteOk: false }),
    fetchImpl: gateFetch("OK"),
    nodeVersion: "20.0.0",
    generatedAt: "2026-12-18T05:00:00.000Z"
  });
  assert.equal(result.ok, false);
  assert.equal(result.summary.fail, 7);
  assert.equal(result.summary.warn, 1);
  const text = formatPreflight(result);
  assert.match(text, /NOT READY \(0 pass, 1 warn, 7 fail\)/);
  assert.match(text, /❌ Node\.js version: v20\.0\.0 is older than 22\.18/);
  assert.match(text, /→ Install Node\.js 22\.18/);
  assert.match(text, /❌ Omega live model: OMEGA_LIVE_MODEL is not set/);
  assert.match(text, /❌ Tirion coding agent/);
  assert.match(text, /❌ SonarQube quality gate: SONAR_TOKEN is not set/);
  assert.match(text, /❌ Public GitHub repo: no git `origin` remote/);
  assert.match(text, /❌ 6-hour unattended run log/);
  assert.match(text, /Fix the ❌ items above/);
});
