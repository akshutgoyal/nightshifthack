import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "./logger.js";
import { generateMorningReport } from "./morning-report.js";
import { ensureDir, readJsonIfExists, writeJsonAtomic } from "./storage.js";
import { findActiveShift, findUnfinishedCycle, listCycleStates, resumeCycle, runCycle } from "./workflow.js";

export const realClock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

function stamp(date) {
  return date.toISOString().slice(11, 19).replaceAll(":", "");
}

function nextCycleIndex(cyclesDir) {
  if (!existsSync(cyclesDir)) return 1;
  let highest = 0;
  for (const name of readdirSync(cyclesDir)) {
    const match = /^cycle-(\d+)$/.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

function countCompletedCycles(cyclesDir) {
  return listCycleStates(cyclesDir).filter((entry) => entry.state.status === "completed").length;
}

function updateShiftState(shiftDir, shiftState, cyclesDir, clock) {
  shiftState.cyclesCompleted = countCompletedCycles(cyclesDir);
  shiftState.updatedAt = clock.now().toISOString();
  writeJsonAtomic(join(shiftDir, "shift.json"), shiftState);
}

function markPreviousShiftAbandoned(runsDir) {
  const previous = findActiveShift(runsDir);
  if (!previous) return;
  writeJsonAtomic(join(previous.shiftDir, "shift.json"), { ...previous.state, status: "abandoned" });
}

/**
 * Run an unattended night shift: repeated probe → triage → repair → verify → gate cycles until
 * `hours` elapse, then write (and optionally post) the morning report.
 *
 * Crash-safe: the shift directory and an active marker are persisted up front. Re-running
 * `shift` picks up the same shift, resumes an interrupted cycle from its checkpoint, and keeps
 * working until the original deadline.
 */
export async function runShift({
  cfg,
  runsDir = cfg.runsDir,
  hours = cfg.defaultHours,
  intervalMinutes = cfg.defaultIntervalMinutes,
  newShift = false,
  clock = realClock,
  echo = true,
  keyless = false
}) {
  ensureDir(runsDir);
  const activeFile = join(runsDir, ".active-shift.json");

  let shiftDir;
  let shiftState;
  let resumedShift = false;

  if (!newShift) {
    const active = findActiveShift(runsDir);
    if (active) {
      shiftDir = active.shiftDir;
      shiftState = active.state;
      resumedShift = true;
    }
  }
  if (newShift) markPreviousShiftAbandoned(runsDir);

  if (!shiftDir) {
    const now = clock.now();
    const datePart = now.toISOString().slice(0, 10);
    const stampPart = stamp(now);
    let candidate = join(runsDir, datePart, `shift-${stampPart}`);
    let suffix = 2;
    while (existsSync(candidate)) {
      candidate = join(runsDir, datePart, `shift-${stampPart}-${suffix}`);
      suffix += 1;
    }
    shiftDir = candidate;
    ensureDir(shiftDir);
    shiftState = {
      shiftId: `shift-${datePart}-${stampPart}`,
      shiftDir,
      status: "running",
      startedAt: now.toISOString(),
      endsAt: new Date(now.getTime() + hours * 3_600_000).toISOString(),
      hours,
      intervalMinutes,
      probeRounds: cfg.probeRounds
    };
    writeJsonAtomic(join(shiftDir, "shift.json"), shiftState);
    writeJsonAtomic(activeFile, { shiftDir });
  }

  const logger = createLogger(shiftDir, { echo, now: clock.now });

  if (resumedShift) {
    logger.log("SHIFT", `resuming shift ${shiftState.shiftId} (ends ${shiftState.endsAt})`);
    logger.event("shift.resumed", { shiftDir, startedAt: shiftState.startedAt, endsAt: shiftState.endsAt });
  } else {
    const mode = keyless || cfg.keyless ? "keyless-scripted" : (process.env.OMEGA_LIVE_MODEL?.trim() || "keyless-scripted");
    logger.log("SHIFT", `night shift started: ${shiftState.hours}h, one cycle every ${shiftState.intervalMinutes} min, until ${shiftState.endsAt}`, { mode });
    logger.event("shift.started", {
      shiftDir,
      hours: shiftState.hours,
      intervalMinutes: shiftState.intervalMinutes,
      endsAt: shiftState.endsAt,
      probeRounds: cfg.probeRounds,
      mode
    });
  }

  const cyclesDir = join(shiftDir, "cycles");
  ensureDir(cyclesDir);

  // First finish any cycle that a previous process died in the middle of.
  const interrupted = findUnfinishedCycle(shiftDir);
  if (interrupted) {
    logger.log("SHIFT", `found unfinished cycle ${interrupted.state.cycleId} - resuming from checkpoint before continuing`);
    logger.event("shift.resumed_cycle", { cycleId: interrupted.state.cycleId, dir: interrupted.dir });
    const resumed = await resumeCycle({ cfg, logger, runDir: interrupted.dir, keyless });
    logger.log("SHIFT", `resumed cycle ${interrupted.state.cycleId} finished with status ${resumed.status}`, { outcome: resumed.outcome?.status ?? resumed.error });
  }

  const deadlineMs = Date.parse(shiftState.endsAt);
  while (clock.now().getTime() < deadlineMs) {
    const cycleIndex = nextCycleIndex(cyclesDir);
    const cycleId = `cycle-${String(cycleIndex).padStart(3, "0")}`;
    const runDir = join(cyclesDir, cycleId);
    logger.log("SHIFT", `starting ${cycleId} (${cycleIndex} in this shift)`);

    let result;
    try {
      result = await runCycle({ cfg, logger, runDir, cycleId, cycleIndex, keyless });
    } catch (error) {
      logger.log("SHIFT", `${cycleId} crashed before completing: ${error.message}`);
      logger.event("cycle.failed", { cycleId, error: error.message });
      result = { status: "failed", error: error.message };
    }
    updateShiftState(shiftDir, shiftState, cyclesDir, clock);
    const summary = result.status === "completed" ? result.outcome?.status ?? "completed" : `FAILED (${result.error ?? "unknown error"})`;
    logger.log("SHIFT", `${cycleId} finished: ${summary}`);

    const remainingMs = deadlineMs - clock.now().getTime();
    if (remainingMs <= 0) break;
    const sleepMs = Math.min(intervalMinutes * 60_000, remainingMs);
    logger.log("SHIFT", `sleeping ${Math.round(sleepMs / 60_000)} min until the next check`);
    await clock.sleep(sleepMs);
  }

  const completedAt = clock.now().toISOString();
  shiftState.cyclesCompleted = countCompletedCycles(cyclesDir);
  logger.log("SHIFT", `night shift window complete after ${shiftState.cyclesCompleted} completed cycle(s)`);
  logger.event("shift.completed", {
    shiftDir,
    completedAt,
    cyclesCompleted: shiftState.cyclesCompleted,
    plannedHours: shiftState.hours
  });

  const report = await generateMorningReport({
    logDir: shiftDir,
    cfg,
    post: Boolean(cfg.morningReportWebhookUrl),
    generatedAt: completedAt
  });
  logger.log("REPORT", `morning report written to ${report.reportPath} (HTML: ${report.htmlPath})`, report.posted ? { webhook: "posted" } : { webhook: report.postReason });
  logger.event("morning_report.generated", { reportPath: report.reportPath, htmlPath: report.htmlPath, webhookPosted: report.posted, webhookReason: report.postReason });

  const finalState = { ...shiftState, status: "completed", completedAt, updatedAt: completedAt };
  writeJsonAtomic(join(shiftDir, "shift.json"), finalState);
  writeJsonAtomic(activeFile, { shiftDir, lastShiftDir: shiftDir, completedAt });

  return { shiftDir, state: finalState, reportPath: report.reportPath, htmlPath: report.htmlPath, reportMarkdown: report.markdown, report };
}
