import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { createAgents } from "./agents.js";
import { ensureTargetRepo, fixBranchName, resetTargetForFreshCycle } from "./git-target.js";
import { createModel, SCRIPTED_MODEL_ID } from "./model.js";
import { safePathWithin } from "./safe-path.js";
import { ensureDir, readJsonIfExists, writeJsonAtomic } from "./storage.js";
import { createCycleTools } from "./tools.js";

export const WORKFLOW_ID = "nightshift-flaky-hunter";

function errorText(event) {
  if (typeof event.error === "string") return event.error;
  return event.error?.message ?? event.step?.error?.message ?? "unknown error";
}

function handleWorkflowEvent(event, { logger, cycleId, runDir }) {
  switch (event.kind) {
    case "workflow.step.started":
      logger.log("STEP", `started ${event.nodeId} (${event.nodeKind}) - superstep ${event.superstep}`);
      logger.event("workflow.step.started", { cycleId, nodeId: event.nodeId, nodeKind: event.nodeKind, superstep: event.superstep });
      break;
    case "workflow.step.finished":
      logger.log("STEP", `finished ${event.nodeId} (${event.nodeKind}) - superstep ${event.superstep}`);
      logger.event("workflow.step.finished", { cycleId, nodeId: event.nodeId, nodeKind: event.nodeKind, superstep: event.superstep });
      break;
    case "workflow.step.failed":
      logger.log("STEP", `FAILED ${event.nodeId} - superstep ${event.superstep}: ${errorText(event)}`);
      logger.event("workflow.step.failed", { cycleId, nodeId: event.nodeId, nodeKind: event.nodeKind, superstep: event.superstep, error: errorText(event) });
      break;
    case "workflow.checkpointed": {
      const checkpoint = event.checkpoint;
      writeJsonAtomic(join(runDir, "checkpoint.json"), {
        workflowId: event.workflowId,
        workflowRunId: event.workflowRunId,
        savedAt: logger.nowIso(),
        checkpoint
      });
      const completed = checkpoint.completedNodeIds ?? [];
      const next = checkpoint.nextNodeIds ?? [];
      logger.log("CHECKPOINT", `saved at superstep ${checkpoint.superstep}: completed [${completed.join(", ")}] next [${next.join(", ")}]`);
      logger.event("workflow.checkpoint.saved", { cycleId, superstep: checkpoint.superstep, completed, next });
      break;
    }
    case "workflow.finished":
      logger.log("WORKFLOW", `workflow ${event.workflowId} finished`);
      logger.event("workflow.finished", { cycleId, workflowId: event.workflowId, workflowRunId: event.workflowRunId });
      break;
    case "workflow.failed":
      logger.log("WORKFLOW", `workflow ${event.workflowId} failed: ${errorText(event)}`);
      logger.event("workflow.failed", { cycleId, workflowId: event.workflowId, error: errorText(event) });
      break;
    default:
      break;
  }
}

export function buildCycleWorkflow({ agents, input }) {
  if (input.seeds.length !== input.timezones.length) {
    throw new Error("Probe seeds and timezones must have the same length");
  }
  const steps = [inputStep()];
  input.seeds.forEach((seed, index) => {
    steps.push(toolStep(`probe_${index + 1}`, "run_test_round", {
      arguments: { round: index + 1, seed, timezone: input.timezones[index] }
    }));
  });

  const probeLines = input.seeds.map((_, index) => `Round ${index + 1}: {{nodes.probe_${index + 1}.content}}`);
  const scoutInput = [
    `Target repository: {{input.targetDir}}`,
    `Probe results across ${input.seeds.length} test-suite rounds (seeded test order and timezone vary per round):`,
    ...probeLines,
    "Classify every test as flaky, alwaysFailing, or stable, then call record_triage exactly once with the classification and a short brief for the Fixer. Finish with a one-line summary."
  ].join("\n");

  const fixerInput = [
    "Triage from the Scout:",
    "{{nodes.scout.content}}",
    "",
    "Follow your runbook: if there are flaky tests, call tirion_fix, then verify_fix if Tirion succeeded, then check_sonar_gate if verification passed. Never edit files yourself and never claim the change is merged; the finalize guard merges only when verification passed and the quality gate is OK."
  ].join("\n");

  steps.push(agentStep("scout", agents.scout, { input: scoutInput }));
  steps.push(agentStep("fixer", agents.fixer, { input: fixerInput }));
  steps.push(toolStep("finalize", "finalize_cycle", { arguments: {} }));
  steps.push(outputStep("final", { inputFrom: "nodes.finalize.content" }));

  return defineWorkflow({ id: WORKFLOW_ID, name: "Night Shift flaky test hunter", steps }).workflow;
}

function createRuntimeContext({ cfg, logger, runDir, cycleId, demoHang, keyless }) {
  const branch = fixBranchName(cycleId);
  const tools = createCycleTools({ cfg, logger, runDir, cycleId, branch, demoHang });
  const model = createModel({ keyless: keyless || cfg.keyless, runDir });
  const agents = createAgents(model.id, tools);

  const toolRegistry = new ToolRegistry();
  for (const definition of tools.all) toolRegistry.register(definition);
  const providerRegistry = new ProviderRegistry().register(model);
  const runtime = new OmegaRuntime({ tools: toolRegistry, providers: providerRegistry });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [agents.scout, agents.fixer],
    // Tool nodes are idempotent by design (probes are reads; tirion_fix resets its branch; the
    // finalize guard re-reads the artifacts), so replaying an in-flight step after a crash is safe.
    journal: false,
    onEvent: (event) => handleWorkflowEvent(event, { logger, cycleId, runDir })
  });
  return { branch, model, agents, runner };
}

async function executeCycle({ cfg, logger, runDir, cycleId, state, statePath, savedCheckpoint, demoHang, keyless }) {
  const input = savedCheckpoint ? savedCheckpoint.checkpoint.state.input : state.input;
  const context = createRuntimeContext({ cfg, logger, runDir, cycleId, demoHang, keyless });
  const workflow = buildCycleWorkflow({ agents: context.agents, input });
  const mode = context.model.id === SCRIPTED_MODEL_ID ? "keyless-scripted" : "live";

  let result;
  if (savedCheckpoint) {
    const checkpoint = savedCheckpoint.checkpoint;
    const stepNumber = (checkpoint.completedNodeIds?.length ?? checkpoint.superstep ?? 0) + 1;
    const totalSteps = input.seeds.length + 5;
    const completed = checkpoint.completedNodeIds ?? [];
    const next = checkpoint.nextNodeIds ?? [];
    logger.log("RESUME", `resuming ${cycleId} from checkpoint at superstep ${checkpoint.superstep}: completed [${completed.join(", ")}] -> next [${next.join(", ")}] (step ${stepNumber} of ${totalSteps})`, { model: context.model.id });
    logger.event("workflow.resumed", { cycleId, superstep: checkpoint.superstep, completed, next, stepNumber, totalSteps, model: context.model.id, mode });
    result = await context.runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint });
  } else {
    logger.log("CYCLE", `cycle ${cycleId} workflow started`, { model: context.model.id, probeRounds: input.seeds.length, targetDir: cfg.targetDir });
    logger.event("cycle.started", {
      cycleId,
      cycleIndex: state.cycleIndex,
      model: context.model.id,
      mode,
      probeRounds: input.seeds.length,
      targetDir: cfg.targetDir
    });
    result = await context.runner.run(workflow, { input });
  }

  const steps = (result.steps ?? []).map((step) => ({ nodeId: step.nodeId, kind: step.kind, status: step.status }));

  if (result.status === "succeeded") {
    const outcome = result.output && typeof result.output === "object"
      ? result.output
      : { status: "succeeded", value: result.output };
    writeJsonAtomic(statePath, { ...state, status: "completed", finishedAt: logger.nowIso(), outcome, steps });
    logger.log("CYCLE", `cycle ${cycleId} completed with outcome: ${outcome.status}`, outcome.reason ? { reason: outcome.reason } : { commit: outcome.commit });
    logger.event("cycle.completed", {
      cycleId,
      status: outcome.status,
      reason: outcome.reason ?? null,
      commit: outcome.commit ?? null,
      testsFixed: outcome.testsFixed ?? []
    });
    return { status: "completed", outcome, result };
  }

  const error = typeof result.output?.error === "string" ? result.output.error : "workflow did not succeed";
  writeJsonAtomic(statePath, { ...state, status: "failed", finishedAt: logger.nowIso(), error, steps });
  logger.log("CYCLE", `cycle ${cycleId} FAILED: ${error}`);
  logger.event("cycle.failed", { cycleId, error });
  return { status: "failed", error, result };
}

/** Run a brand new cycle: reset the target repo to main, then run the workflow with checkpoints. */
export async function runCycle({ cfg, logger, runDir, cycleId, cycleIndex = 0, demoHang = null, keyless = false }) {
  const resolvedRunDir = safePathWithin(cfg.runsDir, runDir, "run directory");
  ensureDir(resolvedRunDir);
  resetTargetForFreshCycle(cfg, logger);

  const statePath = join(resolvedRunDir, "state.json");
  const input = {
    cycleId,
    targetDir: cfg.targetDir,
    probeRounds: cfg.probeRounds,
    seeds: [...cfg.probeSeeds],
    timezones: [...cfg.probeTimezones]
  };
  const state = {
    cycleId,
    cycleIndex,
    runDir: resolvedRunDir,
    logDir: logger.logDir,
    targetDir: cfg.targetDir,
    status: "running",
    startedAt: logger.nowIso(),
    input
  };
  writeJsonAtomic(statePath, state);
  return executeCycle({ cfg, logger, runDir: resolvedRunDir, cycleId, state, statePath, demoHang, keyless });
}

/** Resume an interrupted cycle from its saved checkpoint. Completed steps are not re-run. */
export async function resumeCycle({ cfg, logger, runDir, keyless = false }) {
  const resolvedRunDir = safePathWithin(cfg.runsDir, runDir, "run directory");
  const statePath = join(resolvedRunDir, "state.json");
  const state = readJsonIfExists(statePath);
  if (!state) throw new Error(`No cycle state found at ${statePath}`);

  if (state.status === "completed") {
    logger.log("RESUME", `cycle ${state.cycleId} is already completed (${state.outcome?.status ?? "unknown"})`);
    return { status: "completed", alreadyCompleted: true, outcome: state.outcome };
  }

  // Never trust persisted target/log paths: always use the configured target and caller logger.
  const resumeCfg = { ...cfg };
  ensureTargetRepo(resumeCfg, logger);

  const savedCheckpoint = readJsonIfExists(join(resolvedRunDir, "checkpoint.json"));
  if (!savedCheckpoint?.checkpoint) {
    throw new Error(`No checkpoint found in ${resolvedRunDir}; start a fresh cycle instead.`);
  }

  if (savedCheckpoint.checkpoint.phase === "finished") {
    const outcome = readJsonIfExists(join(resolvedRunDir, "outcome.json")) ?? { status: "completed" };
    writeJsonAtomic(statePath, { ...state, status: "completed", finishedAt: logger.nowIso(), outcome });
    logger.log("RESUME", `cycle ${state.cycleId} had already finished its workflow; recorded outcome ${outcome.status}`);
    logger.event("cycle.completed", { cycleId: state.cycleId, status: outcome.status, reason: outcome.reason ?? null, commit: outcome.commit ?? null });
    return { status: "completed", outcome, alreadyCompleted: true };
  }

  const runningState = { ...state, status: "running", resumedAt: logger.nowIso(), logDir: logger.logDir };
  writeJsonAtomic(statePath, runningState);
  logger.event("cycle.resume.requested", { cycleId: state.cycleId, previousStatus: state.status });
  return executeCycle({
    cfg: resumeCfg,
    logger,
    runDir: resolvedRunDir,
    cycleId: state.cycleId,
    state: runningState,
    statePath,
    savedCheckpoint,
    demoHang: null,
    keyless
  });
}

/** Every state.json under runsDir, newest first. */
export function listCycleStates(runsDir) {
  if (!existsSync(runsDir)) return [];
  const states = [];
  for (const relative of readdirSync(runsDir, { recursive: true })) {
    if (typeof relative !== "string" || !relative.endsWith("state.json")) continue;
    const dir = resolve(runsDir, dirname(relative));
    const statePath = join(dir, "state.json");
    const state = readJsonIfExists(statePath);
    if (!state) continue;
    states.push({ dir, statePath, state, mtimeMs: statSync(statePath).mtimeMs });
  }
  return states.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function hasCheckpoint(dir) {
  const saved = readJsonIfExists(join(dir, "checkpoint.json"));
  return Boolean(saved?.checkpoint);
}

/** Newest cycle whose process died mid-run (status "running") and has a usable checkpoint. */
export function findUnfinishedCycle(runsDir) {
  return listCycleStates(runsDir).find((entry) => entry.state.status === "running" && hasCheckpoint(entry.dir));
}

/** Newest cycle that can be resumed explicitly: interrupted or failed with a checkpoint. */
export function findResumableCycle(runsDir) {
  return listCycleStates(runsDir).find(
    (entry) => (entry.state.status === "running" || entry.state.status === "failed") && hasCheckpoint(entry.dir)
  );
}

function listShiftStateDirs(runsDir) {
  if (!existsSync(runsDir)) return [];
  const dirs = [];
  for (const relative of readdirSync(runsDir, { recursive: true })) {
    if (typeof relative === "string" && relative.endsWith("shift.json")) {
      dirs.push(resolve(runsDir, dirname(relative)));
    }
  }
  return dirs;
}

/** Find the active shift by scanning runsDir (never trust a path stored in the marker JSON). */
export function findActiveShift(runsDir) {
  if (!existsSync(join(runsDir, ".active-shift.json"))) return undefined;
  for (const shiftDir of listShiftStateDirs(runsDir)) {
    const state = readJsonIfExists(join(shiftDir, "shift.json"));
    if (state && (state.status === "running" || state.status === "paused")) {
      return { shiftDir, state };
    }
  }
  return undefined;
}
