#!/usr/bin/env node
// Pull-the-plug test: start a cycle, SIGKILL it in the middle of the Fixer job, then restart from
// the saved checkpoint and prove completed steps were not re-run.
//
// Default (no flag): keyless dry run using the scripted model + fixtures/demo-tirion.mjs stub, so
// it works without any credentials. For the real demo recording run: `npm run demo:crash -- --live`
// with OMEGA_LIVE_MODEL, the provider key, SONAR_TOKEN and an authenticated Tirion in .env.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { ensureTargetRepo } from "../src/git-target.js";
import { createLogger } from "../src/logger.js";
import { ensureDir, readJsonIfExists, readJsonLines } from "../src/storage.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "src", "cli.js");
const DEMO_STUB = join(ROOT, "fixtures", "demo-tirion.mjs");

const envFile = join(ROOT, ".env");
if (process.env.NODE_TEST_CONTEXT === undefined && existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    process.stderr.write(`warning: could not load .env: ${error.message}\n`);
  }
}

const live = process.argv.includes("--live");
const dryRun = !live;
if (live && !process.env.OMEGA_LIVE_MODEL?.trim()) {
  process.stderr.write("--live needs OMEGA_LIVE_MODEL (and its provider key) configured in .env or the environment.\n");
  process.exit(1);
}

const cfg = loadConfig(process.env);
const childEnv = {
  ...process.env,
  ...(dryRun ? { NIGHTSHIFT_KEYLESS: "1", TIRION_BIN: DEMO_STUB } : {})
};

const now = new Date();
const datePart = now.toISOString().slice(0, 10);
const stamp = now.toISOString().slice(11, 19).replaceAll(":", "");
const runDir = join(cfg.runsDir, datePart, `demo-crash-${stamp}`);
if (existsSync(runDir)) rmSync(runDir, { recursive: true, force: true });
ensureDir(runDir);
childEnv.NIGHTSHIFT_RUN_DIR = runDir;
const logger = createLogger(runDir);

logger.log("DEMO", dryRun
  ? "pull-the-plug demo (keyless dry run: scripted model + fixtures/demo-tirion.mjs stub)"
  : `pull-the-plug demo (live model ${process.env.OMEGA_LIVE_MODEL}, real Tirion)`);
logger.log("DEMO", `run directory: ${runDir}`);

// Start from a fresh flaky fixture when the default target repo is in use.
const defaultTarget = resolve(ROOT, ".nightshift/target");
if (cfg.targetDir === defaultTarget) {
  rmSync(cfg.targetDir, { recursive: true, force: true });
  ensureTargetRepo(cfg, logger);
} else {
  logger.log("DEMO", `using configured target repo ${cfg.targetDir} (not reset) - make sure it has flaky tests`);
}

function spawnCli(args) {
  return spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: childEnv, stdio: "inherit" });
}

function waitForExit(child) {
  return new Promise((resolveExit) => {
    child.on("exit", (code, signal) => resolveExit({ code, signal }));
  });
}

async function waitForFile(path, child, timeoutMs = 60_000) {
  const started = Date.now();
  while (!existsSync(path)) {
    if (child.exitCode !== null) {
      throw new Error(`child exited early (code ${child.exitCode}) before reaching the hang point`);
    }
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${path}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

function fail(message) {
  logger.log("DEMO", `FAILED: ${message}`);
  process.exitCode = 1;
}

try {
  logger.log("DEMO", "PHASE 1: start a cycle and let it run into the middle of the Fixer job");
  logger.log("DEMO", `command: NIGHTSHIFT_RUN_DIR=${runDir} node src/cli.js cycle --fresh --demo-hang tirion_fix`);
  const child = spawnCli(["cycle", "--fresh", "--demo-hang", "tirion_fix"]);

  const markerPath = join(runDir, "hang.marker");
  await waitForFile(markerPath, child);
  const marker = readJsonIfExists(markerPath);
  logger.log("DEMO", `cycle reached tirion_fix and is now hung inside the Fixer step (pid ${marker?.pid})`);

  await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  child.kill("SIGKILL");
  const crash = await waitForExit(child);
  logger.log("DEMO", `SIGKILL sent to the cycle process (exit code ${crash.code}, signal ${crash.signal}) - simulating a 3 AM crash`);

  const saved = readJsonIfExists(join(runDir, "checkpoint.json"));
  const checkpoint = saved?.checkpoint;
  if (!checkpoint) throw new Error("no checkpoint.json on disk after the crash");
  const completed = checkpoint.completedNodeIds ?? [];
  const next = checkpoint.nextNodeIds ?? [];
  const probeRounds = checkpoint.state?.input?.seeds?.length ?? cfg.probeRounds;
  const totalSteps = probeRounds + 5;
  const nextStep = completed.length + 1;
  logger.log("PROOF", `checkpoint on disk: superstep ${checkpoint.superstep}, completed [${completed.join(", ")}], next [${next.join(", ")}]`);
  logger.log("PROOF", `the process stopped mid-job: next work is '${next[0]}' (step ${nextStep} of ${totalSteps})`);

  logger.log("DEMO", "PHASE 2: start it again and let it pick up from the saved checkpoint");
  logger.log("DEMO", `command: NIGHTSHIFT_RUN_DIR=${runDir} node src/cli.js resume`);
  const resumeChild = spawnCli(["resume"]);
  const resumed = await waitForExit(resumeChild);

  const events = readJsonLines(join(runDir, "events.jsonl"));
  const probeCount = events.filter((event) => event.event === "probe.completed").length;
  const triageCount = events.filter((event) => event.event === "triage.recorded").length;
  const resumeEvents = events.filter((event) => event.event === "workflow.resumed");
  const outcome = readJsonIfExists(join(runDir, "outcome.json"));

  logger.log("PROOF", "pull-the-plug proof:");
  logger.log("PROOF", `  probe rounds logged: ${probeCount} (expected ${probeRounds} - completed probes were not re-run)`);
  logger.log("PROOF", `  Scout triage calls: ${triageCount} (expected 1 - Scout was not re-run)`);
  logger.log("PROOF", `  workflow.resumed events: ${resumeEvents.length} (re-entered at superstep ${resumeEvents[0]?.superstep ?? "?"})`);
  logger.log("PROOF", `  resume process exit code: ${resumed.code}`);
  const outcomeReason = outcome?.reason ? ` - ${outcome.reason}` : "";
  logger.log("PROOF", `  cycle outcome after resume: ${outcome?.status ?? "unknown"}${outcomeReason}`);

  const passes = resumed.code === 0 && probeCount === probeRounds && triageCount === 1 && resumeEvents.length === 1;
  if (!passes) {
    fail("pull-the-plug proof did not hold; see log above");
  } else {
    logger.log("DEMO", "PASS: the cycle resumed from its last saved step without repeating completed work");
    if (dryRun) {
      logger.log("DEMO", "this was a keyless dry run; the gate is expected to block the merge without SONAR_TOKEN");
      logger.log("DEMO", "for the real recording: configure .env (OMEGA_LIVE_MODEL, provider key, SONAR_TOKEN), run `tirion auth login`, then `npm run demo:crash -- --live`");
    }
  }
} catch (error) {
  fail(error.message);
}
