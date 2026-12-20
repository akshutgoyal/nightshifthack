#!/usr/bin/env node
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, overrideConfig, PROJECT_ROOT } from "./config.js";
import { ensureTargetRepo } from "./git-target.js";
import { createLogger } from "./logger.js";
import { generateMorningReport } from "./morning-report.js";
import { formatPreflight, runPreflight } from "./preflight.js";
import { safePathWithin } from "./safe-path.js";
import { ensureDir, readJsonIfExists } from "./storage.js";
import { runShift } from "./shift.js";
import { findActiveShift, findResumableCycle, findUnfinishedCycle, resumeCycle, runCycle } from "./workflow.js";

const USAGE = `Night Shift — durable flaky-test hunter (Omega + Tirion)

Usage: node src/cli.js <command> [options]

Commands:
  cycle              Run one fresh cycle (or resume an interrupted one)
  resume             Resume the newest interrupted or failed cycle
  shift              Run unattended cycles until --hours elapse, then write the morning report
  report             Print/write the morning report for the latest run
  status             Show config, active shift, and checkpoint status as JSON
  preflight          Check live model, Tirion auth, SonarQube gate, GitHub remote and 6h run log
  demo-reset         Delete and recreate .nightshift/target from fixtures/demo-repo

Common options:
  --runs-dir <dir>        Where run logs live (default: runs/)
  --target-dir <dir>      Target repo the agents watch (default: .nightshift/target)
  --probe-rounds <n>      Probe rounds per cycle (default: 3)
  --keyless               Force the scripted model (dry runs and tests)

cycle options:
  --run-dir <dir>         Use a specific cycle run directory
  --fresh                 Force a new cycle even if an interrupted cycle exists
  --demo-hang <step>      Demo only: hang at "tirion_fix" so the pull-the-plug test can kill it

shift options:
  --hours <n>             Shift length in hours (default: 6)
  --interval-minutes <n>  Minutes between cycle starts (default: 15)
  --new                   Abandon any active shift and start a new one

report options:
  --run-dir <dir>         Run directory (shift dir or standalone cycle dir)
  --post                  Post the report to MORNING_REPORT_WEBHOOK_URL if configured
`;

const COMMON_OPTIONS = {
  "runs-dir": { type: "string" },
  "target-dir": { type: "string" },
  "probe-rounds": { type: "string" },
  keyless: { type: "boolean" }
};

function loadDotEnv() {
  // Under `node --test`, ignore a developer's .env so tests stay deterministic and keyless.
  if (process.env.NODE_TEST_CONTEXT !== undefined) return;
  const envPath = join(PROJECT_ROOT, ".env");
  if (!existsSync(envPath)) return;
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    process.stderr.write(`warning: could not load .env: ${error.message}\n`);
  }
}

function parseOptions(args, options) {
  return parseArgs({ args, options, allowPositionals: false, strict: true }).values;
}

function buildConfig(values) {
  const targetDir = values["target-dir"] === undefined
    ? undefined
    : safePathWithin(PROJECT_ROOT, values["target-dir"], "--target-dir");
  const runsDir = values["runs-dir"] === undefined
    ? undefined
    : safePathWithin(PROJECT_ROOT, values["runs-dir"], "--runs-dir");
  return overrideConfig(loadConfig(process.env), {
    probeRounds: values["probe-rounds"],
    targetDir,
    runsDir
  });
}

function newCycleRunDir(runsDir, now = new Date()) {
  const datePart = now.toISOString().slice(0, 10);
  const stamp = now.toISOString().slice(11, 19).replaceAll(":", "");
  let dir = join(runsDir, datePart, `cycle-${stamp}`);
  let suffix = 2;
  while (existsSync(dir)) {
    dir = join(runsDir, datePart, `cycle-${stamp}-${suffix}`);
    suffix += 1;
  }
  return dir;
}

function cycleDetail(outcome) {
  if (outcome.reason) return ` — ${outcome.reason}`;
  if (outcome.commit) return ` (commit ${String(outcome.commit).slice(0, 12)})`;
  return "";
}

function printCycleResult(result, runDir) {
  if (result.alreadyCompleted) {
    process.stdout.write(`Cycle already completed: ${result.outcome?.status ?? "unknown"} (${runDir})\n`);
    return;
  }
  if (result.status === "completed") {
    const outcome = result.outcome ?? {};
    process.stdout.write(`\nCycle completed: ${outcome.status ?? "succeeded"}${cycleDetail(outcome)}\nRun artifacts: ${runDir}\n`);
    return;
  }
  process.stdout.write(`\nCycle failed: ${result.error ?? "unknown error"}\nRun artifacts: ${runDir}\n`);
}

function finishCycleCommand(result, runDir) {
  printCycleResult(result, runDir);
  process.exitCode = result.status === "completed" ? 0 : 1;
}

async function startFreshCycle({ cfg, runDir, cycleId, demoHang, keyless }) {
  const safeRunDir = safePathWithin(cfg.runsDir, runDir, "cycle run directory");
  const logger = createLogger(safeRunDir, { baseDir: cfg.runsDir });
  const result = await runCycle({ cfg, logger, runDir: safeRunDir, cycleId, demoHang, keyless });
  finishCycleCommand(result, safeRunDir);
}

async function resumeCycleAt({ cfg, runDir, state, keyless, autoResumed = false }) {
  const safeRunDir = safePathWithin(cfg.runsDir, runDir, "cycle run directory");
  const logDir = safePathWithin(cfg.runsDir, state.logDir ?? safeRunDir, "cycle log directory");
  const logger = createLogger(logDir, { baseDir: cfg.runsDir });
  if (autoResumed) {
    logger.log("CLI", `found interrupted cycle ${state.cycleId} in runs/ - resuming from its checkpoint (use --fresh for a new cycle)`);
  }
  const result = await resumeCycle({ cfg, logger, runDir: safeRunDir, keyless });
  finishCycleCommand(result, safeRunDir);
}

async function cmdCycle(args) {
  const values = parseOptions(args, {
    ...COMMON_OPTIONS,
    "run-dir": { type: "string" },
    fresh: { type: "boolean" },
    "demo-hang": { type: "string" }
  });
  const cfg = buildConfig(values);
  const keyless = Boolean(values.keyless) || cfg.keyless;
  ensureDir(cfg.runsDir);
  const demoHang = values["demo-hang"] ?? null;

  let runDir = values["run-dir"]
    ? safePathWithin(cfg.runsDir, resolve(PROJECT_ROOT, values["run-dir"]), "--run-dir")
    : undefined;
  if (values.fresh) {
    runDir = runDir ?? newCycleRunDir(cfg.runsDir);
    if (existsSync(join(runDir, "state.json"))) {
      throw new Error(`--fresh was given but ${runDir} already has a cycle state; pick a new --run-dir.`);
    }
    await startFreshCycle({ cfg, runDir, cycleId: basename(runDir), demoHang, keyless });
    return;
  }

  if (runDir) {
    const state = readJsonIfExists(join(runDir, "state.json"));
    if (state?.status === "completed") {
      printCycleResult({ alreadyCompleted: true, outcome: state.outcome }, runDir);
      return;
    }
    if (state) {
      await resumeCycleAt({ cfg, runDir, state, keyless });
      return;
    }
    await startFreshCycle({ cfg, runDir, cycleId: basename(runDir), demoHang, keyless });
    return;
  }

  const unfinished = findUnfinishedCycle(cfg.runsDir);
  if (unfinished) {
    await resumeCycleAt({ cfg, runDir: unfinished.dir, state: unfinished.state, keyless, autoResumed: true });
    return;
  }

  runDir = newCycleRunDir(cfg.runsDir);
  await startFreshCycle({ cfg, runDir, cycleId: basename(runDir), demoHang, keyless });
}

async function cmdResume(args) {
  const values = parseOptions(args, { ...COMMON_OPTIONS, "run-dir": { type: "string" } });
  const cfg = buildConfig(values);
  const keyless = Boolean(values.keyless) || cfg.keyless;

  let dir;
  let state;
  if (values["run-dir"]) {
    dir = safePathWithin(cfg.runsDir, resolve(PROJECT_ROOT, values["run-dir"]), "--run-dir");
    state = readJsonIfExists(join(dir, "state.json"));
    if (!state) throw new Error(`No cycle state found in ${dir}`);
  } else {
    const found = findResumableCycle(cfg.runsDir);
    if (!found) {
      process.stdout.write("No resumable cycle found under runs/.\n");
      return;
    }
    dir = safePathWithin(cfg.runsDir, found.dir, "resumable cycle directory");
    state = found.state;
  }

  const logDir = safePathWithin(cfg.runsDir, state.logDir ?? dir, "cycle log directory");
  const logger = createLogger(logDir, { baseDir: cfg.runsDir });
  const result = await resumeCycle({ cfg, logger, runDir: dir, keyless });
  printCycleResult(result, dir);
  process.exitCode = result.status === "completed" ? 0 : 1;
}

async function cmdShift(args) {
  const values = parseOptions(args, {
    ...COMMON_OPTIONS,
    hours: { type: "string" },
    "interval-minutes": { type: "string" },
    new: { type: "boolean" }
  });
  const cfg = buildConfig(values);
  const hours = values.hours !== undefined ? Number.parseFloat(values.hours) : cfg.defaultHours;
  const intervalMinutes = values["interval-minutes"] !== undefined ? Number.parseFloat(values["interval-minutes"]) : cfg.defaultIntervalMinutes;
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("--hours must be a positive number");
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1) throw new Error("--interval-minutes must be at least 1");

  const keyless = Boolean(values.keyless) || cfg.keyless;
  if (!keyless && !process.env.OMEGA_LIVE_MODEL?.trim()) {
    process.stderr.write("warning: OMEGA_LIVE_MODEL is not set - using the keyless scripted model (dry run only, not a real night shift).\n");
  }
  if (!cfg.sonarToken) {
    process.stderr.write("warning: SONAR_TOKEN is not set - the merge guard fails closed and no fix will be merged.\n");
  }

  const result = await runShift({ cfg, hours, intervalMinutes, newShift: Boolean(values.new), keyless });
  process.stdout.write(`\nShift complete: ${result.shiftDir}\nMorning report: ${result.reportPath}\nMorning report (HTML): ${result.htmlPath}\n`);
}

function latestLogDir(runsDir) {
  if (!existsSync(runsDir)) return undefined;
  const candidates = [];
  for (const relative of readdirSync(runsDir, { recursive: true })) {
    if (typeof relative !== "string" || !relative.endsWith("events.jsonl")) continue;
    const file = join(runsDir, relative);
    candidates.push({ dir: dirname(file), mtimeMs: statSync(file).mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.dir;
}

async function cmdReport(args) {
  const values = parseOptions(args, { ...COMMON_OPTIONS, "run-dir": { type: "string" }, post: { type: "boolean" } });
  const cfg = buildConfig(values);
  let logDir;
  if (values["run-dir"]) {
    logDir = safePathWithin(cfg.runsDir, resolve(PROJECT_ROOT, values["run-dir"]), "--run-dir");
  } else {
    const active = readJsonIfExists(join(cfg.runsDir, ".active-shift.json"));
    const candidate = active?.lastShiftDir ?? active?.shiftDir;
    if (candidate) {
      const safeCandidate = safePathWithin(cfg.runsDir, candidate, "last shift directory");
      if (existsSync(join(safeCandidate, "events.jsonl"))) logDir = safeCandidate;
    }
  }
  if (!logDir || !existsSync(join(logDir, "events.jsonl"))) {
    const latest = latestLogDir(cfg.runsDir);
    if (latest) logDir = safePathWithin(cfg.runsDir, latest, "latest run directory");
  }
  if (!logDir) throw new Error("No run logs found under runs/. Pass --run-dir <dir>.");

  const report = await generateMorningReport({ logDir, cfg, post: Boolean(values.post) });
  process.stdout.write(`${report.markdown}\n`);
  process.stdout.write(`Report written to ${report.reportPath}\n`);
  process.stdout.write(`HTML report written to ${report.htmlPath}\n`);
  if (values.post) {
    process.stdout.write(report.posted ? "Morning report posted to webhook.\n" : `Webhook not posted: ${report.postReason}\n`);
  }
}

function cmdStatus(args) {
  const values = parseOptions(args, COMMON_OPTIONS);
  const cfg = buildConfig(values);
  const active = findActiveShift(cfg.runsDir);
  const unfinished = findUnfinishedCycle(cfg.runsDir);
  const checkpoint = unfinished ? readJsonIfExists(join(unfinished.dir, "checkpoint.json"))?.checkpoint : undefined;
  const payload = {
    targetDir: cfg.targetDir,
    targetInitialized: existsSync(join(cfg.targetDir, ".git")),
    probeRounds: cfg.probeRounds,
    model: process.env.OMEGA_LIVE_MODEL?.trim() || null,
    keylessDefault: !process.env.OMEGA_LIVE_MODEL?.trim() || cfg.keyless,
    tirionBin: cfg.tirionBin,
    sonar: {
      host: cfg.sonarHostUrl,
      projectKey: cfg.sonarProjectKey,
      tokenConfigured: Boolean(cfg.sonarToken)
    },
    activeShift: active
      ? { shiftId: active.state.shiftId, status: active.state.status, startedAt: active.state.startedAt, endsAt: active.state.endsAt }
      : null,
    unfinishedCycle: unfinished
      ? {
          cycleId: unfinished.state.cycleId,
          status: unfinished.state.status,
          dir: unfinished.dir,
          checkpoint: checkpoint
            ? { superstep: checkpoint.superstep, completed: checkpoint.completedNodeIds ?? [], next: checkpoint.nextNodeIds ?? [] }
            : null
        }
      : null
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function cmdPreflight(args) {
  const values = parseOptions(args, COMMON_OPTIONS);
  const cfg = buildConfig(values);
  const result = await runPreflight({ cfg });
  process.stdout.write(`${formatPreflight(result)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

function cmdDemoReset(args) {
  const values = parseOptions(args, COMMON_OPTIONS);
  const cfg = buildConfig(values);
  // demo-reset deletes the target directory, so only ever allow it inside the project root.
  const safeTarget = safePathWithin(PROJECT_ROOT, cfg.targetDir, "target directory");
  if (existsSync(safeTarget)) rmSync(safeTarget, { recursive: true, force: true });
  const logger = {
    log: (step, message) => process.stdout.write(`[${step}] ${message}\n`),
    event: () => {}
  };
  ensureTargetRepo({ ...cfg, targetDir: safeTarget }, logger);
  process.stdout.write(`Demo target reset from fixtures/demo-repo: ${safeTarget}\n`);
}

async function main(argv) {
  loadDotEnv();
  const [command = "help", ...rest] = argv;
  switch (command) {
    case "cycle":
      await cmdCycle(rest);
      break;
    case "resume":
      await cmdResume(rest);
      break;
    case "shift":
      await cmdShift(rest);
      break;
    case "report":
      await cmdReport(rest);
      break;
    case "status":
      cmdStatus(rest);
      break;
    case "preflight":
      await cmdPreflight(rest);
      break;
    case "demo-reset":
      cmdDemoReset(rest);
      break;
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(USAGE);
      break;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
      process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`error: ${error.message}\n`);
  process.exitCode = 1;
});
