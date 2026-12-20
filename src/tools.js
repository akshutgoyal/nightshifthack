import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tool } from "@future-agi/omega-core";
import { classifyProbeRounds, collectFailedTests } from "./flake-detector.js";
import { cleanupFixBranch, mergeVerifiedFix, openVerifiedPullRequest, prepareFixBranch } from "./git-target.js";
import { readNumberedJsonFiles } from "./rounds.js";
import { checkQualityGate } from "./sonar.js";
import { readJsonIfExists, writeJson } from "./storage.js";
import { runTestSuite } from "./test-runner.js";
import { runTirionFix } from "./tirion.js";

const EMPTY_INPUT_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false
};

const ARRAY_OF_STRINGS = { type: "array", items: { type: "string" } };

function sameSet(left, right) {
  const sortedLeft = [...left].sort((a, b) => a.localeCompare(b));
  const sortedRight = [...right].sort((a, b) => a.localeCompare(b));
  return sortedLeft.length === sortedRight.length && sortedLeft.every((item, index) => item === sortedRight[index]);
}

function probeClassification(runDir) {
  const rounds = readNumberedJsonFiles(runDir, "round");
  return {
    rounds,
    classification: classifyProbeRounds(rounds.map((round) => ({ round: round.round, tests: round.tests ?? [] })))
  };
}

export function buildFixPrompt({ triage, task, cycleId }) {
  const lines = [
    `Night Shift cycle ${cycleId} watched this repository's test suite and found flaky tests by`,
    "running it repeatedly with different test order seeds and timezones.",
    "",
    "Flaky tests (failed in some rounds, passed in others):",
    ...triage.flaky.map((name) => `- ${name}`),
    ""
  ];
  if (triage.alwaysFailing.length > 0) {
    lines.push(`Tests failing in every round (keep them visible, do not hide them): ${triage.alwaysFailing.join(", ")}`, "");
  }
  lines.push(
    `Agent brief: ${task}`,
    "",
    "Fix the root cause in this repository with the smallest safe change.",
    "Do not delete tests, skip tests, or weaken assertions to make the suite green.",
    "Run the test suite to confirm your fix, then summarize what you changed in one short paragraph."
  );
  return lines.join("\n");
}

async function hangForever(runDir, cycleId) {
  writeFileSync(join(runDir, "hang.marker"), JSON.stringify({ cycleId, pid: process.pid, at: new Date().toISOString() }));
  // A pending promise alone does not keep Node alive; this interval does.
  await new Promise(() => {
    setInterval(() => {}, 1 << 30);
  });
}

function attemptsPath(runDir) {
  return join(runDir, "attempts.json");
}

function readAttempts(runDir) {
  return readJsonIfExists(attemptsPath(runDir))?.count ?? 0;
}

function decideOutcome({ cfg, branch, runDir, triage, tirion, verify, gate, cycleId, logger }) {
  const base = { cycleId, finishedAt: new Date().toISOString() };

  if (!tirion?.ok) {
    cleanupFixBranch(cfg, branch, logger);
    return { ...base, status: "fix_failed", reason: tirion?.error ?? "Tirion did not complete a fix" };
  }
  if (!verify?.ok) {
    cleanupFixBranch(cfg, branch, logger);
    const failures = verify?.failures ?? [];
    return {
      ...base,
      status: "verify_failed",
      reason: failures.length > 0 ? `Tests still failing after fix: ${failures.join(", ")}` : "Verification did not run or failed"
    };
  }
  if (gate?.status !== "OK") {
    cleanupFixBranch(cfg, branch, logger);
    return {
      ...base,
      status: "blocked_by_quality_gate",
      reason: gate?.reason ?? `SonarQube quality gate status: ${gate?.status ?? "not checked"}; fix was not merged`,
      gateStatus: gate?.status ?? "not_checked"
    };
  }

  const commitMessage = `fix(flaky): stabilize ${triage.flaky.join(", ")} [nightshift ${cycleId}]`;
  if (cfg.openPullRequest) {
    const prResult = openVerifiedPullRequest({ cfg, branch, runDir, commitMessage, logger, testNames: triage.flaky, cycleId });
    if (!prResult.opened) {
      cleanupFixBranch(cfg, branch, logger);
      return { ...base, status: "pr_failed", reason: prResult.reason };
    }
    return {
      ...base,
      status: "pr_opened",
      prUrl: prResult.prUrl,
      branch,
      commit: prResult.commit,
      commitMessage,
      testsFixed: triage.flaky,
      gateStatus: gate.status
    };
  }

  const mergeResult = mergeVerifiedFix({ cfg, branch, runDir, commitMessage, logger });
  if (!mergeResult.merged) {
    cleanupFixBranch(cfg, branch, logger);
    return { ...base, status: "merge_failed", reason: mergeResult.reason };
  }
  return {
    ...base,
    status: "merged",
    commit: mergeResult.commit,
    branch,
    commitMessage,
    testsFixed: triage.flaky,
    gateStatus: gate.status
  };
}

/**
 * Create the tools for one cycle. All IO paths and the cycle identity are bound here, so the
 * workflow graph itself stays small and serializable.
 */
export function createCycleTools({ cfg, logger, runDir, cycleId, branch, demoHang = null }) {
  const triagePath = join(runDir, "triage.json");
  const tirionPath = join(runDir, "tirion.json");
  const verifyPath = join(runDir, "verify.json");
  const gatePath = join(runDir, "gate.json");
  const outcomePath = join(runDir, "outcome.json");

  const runTestRound = tool({
    name: "run_test_round",
    description: "Run the target repository's test suite once with a given seeded order and timezone.",
    inputSchema: {
      type: "object",
      properties: {
        round: { type: "integer", minimum: 1 },
        seed: { type: "integer" },
        timezone: { type: "string" }
      },
      required: ["round", "seed", "timezone"],
      additionalProperties: false
    },
    execute: async ({ round, seed, timezone }) => {
      logger.log("PROBE", `round ${round} started`, { seed, timezone });
      logger.event("probe.started", { cycleId, round, seed, timezone });
      const result = await runTestSuite({ targetDir: cfg.targetDir, seed, timezone });
      const record = {
        round,
        seed,
        timezone,
        ok: result.ok,
        passed: result.passed ?? 0,
        failed: result.failed ?? 0,
        tests: result.tests ?? [],
        error: result.error ?? null
      };
      writeJson(join(runDir, `round-${round}.json`), record);
      const failedTests = record.tests.filter((test) => !test.passed).map((test) => test.name);
      logger.log(
        "PROBE",
        result.ok ? `round ${round} finished: ${record.passed} passed, ${record.failed} failed` : `round ${round} could not run: ${record.error}`,
        { seed, timezone, failedTests: failedTests.length > 0 ? failedTests : undefined }
      );
      logger.event("probe.completed", {
        cycleId,
        round,
        seed,
        timezone,
        ok: record.ok,
        passed: record.passed,
        failed: record.failed,
        failedTests,
        error: record.error
      });
      return record;
    }
  });

  const recordTriage = tool({
    name: "record_triage",
    description: "Validate and persist the Scout's classification of probe results.",
    inputSchema: {
      type: "object",
      properties: {
        flaky: ARRAY_OF_STRINGS,
        alwaysFailing: ARRAY_OF_STRINGS,
        stable: ARRAY_OF_STRINGS,
        brief: { type: "string", minLength: 1 }
      },
      required: ["flaky", "alwaysFailing", "stable", "brief"],
      additionalProperties: false
    },
    execute: ({ flaky, alwaysFailing, stable, brief }) => {
      const { rounds, classification } = probeClassification(runDir);
      if (rounds.length === 0) throw new Error("No probe rounds are recorded yet; cannot triage.");
      if (!sameSet(flaky, classification.flaky)) {
        throw new Error(`Triage mismatch for flaky. Expected ${JSON.stringify(classification.flaky)}; check the probe results and call record_triage again.`);
      }
      if (!sameSet(alwaysFailing, classification.alwaysFailing)) {
        throw new Error(`Triage mismatch for alwaysFailing. Expected ${JSON.stringify(classification.alwaysFailing)}; call record_triage again.`);
      }
      if (!sameSet(stable, classification.stable)) {
        throw new Error(`Triage mismatch for stable. Expected ${JSON.stringify(classification.stable)}; call record_triage again.`);
      }
      const cleanBrief = brief.trim();
      if (cleanBrief.length === 0) throw new Error("Triage brief must not be empty.");
      const triage = {
        cycleId,
        flaky: classification.flaky,
        alwaysFailing: classification.alwaysFailing,
        stable: classification.stable,
        brief: cleanBrief,
        generatedAt: new Date().toISOString(),
        rounds: rounds.map((round) => ({ round: round.round, seed: round.seed, timezone: round.timezone, passed: round.passed, failed: round.failed }))
      };
      writeJson(triagePath, triage);
      logger.log("SCOUT", `triage recorded: ${triage.flaky.length} flaky test(s)`, { flaky: triage.flaky, alwaysFailing: triage.alwaysFailing });
      logger.event("triage.recorded", {
        cycleId,
        flaky: triage.flaky,
        alwaysFailing: triage.alwaysFailing,
        stable: triage.stable,
        brief: triage.brief
      });
      return { recorded: true, flaky: triage.flaky, alwaysFailing: triage.alwaysFailing, stable: triage.stable };
    }
  });

  const tirionFix = tool({
    name: "tirion_fix",
    description: "Hand the flaky-test fix to Tirion, Sonar's headless coding agent, inside the target repository.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", minLength: 1, description: "Short instruction describing the repair to make." } },
      required: ["task"],
      additionalProperties: false
    },
    execute: async ({ task }) => {
      const triage = readJsonIfExists(triagePath);
      if (!triage || triage.flaky.length === 0) {
        throw new Error("No flaky tests in the triage report; do not call tirion_fix. Reply with a summary instead.");
      }
      if (demoHang === "tirion_fix") {
        await hangForever(runDir, cycleId);
      }
      const attempts = readAttempts(runDir);
      if (attempts >= cfg.maxFixAttempts) {
        throw new Error(`Retry limit reached (${cfg.maxFixAttempts} attempts). Do not call tirion_fix again; summarize the failure.`);
      }
      writeJson(attemptsPath(runDir), { count: attempts + 1 });
      prepareFixBranch(cfg, branch, logger);

      const prompt = buildFixPrompt({ triage, task, cycleId });
      writeFileSync(join(runDir, "tirion-prompt.txt"), `${prompt}\n`);
      logger.log("TIRION", `handing fix to Tirion (attempt ${attempts + 1}/${cfg.maxFixAttempts})`, { bin: cfg.tirionBin, tests: triage.flaky });
      logger.event("tirion.fix.started", { cycleId, attempt: attempts + 1, bin: cfg.tirionBin, tests: triage.flaky });

      const startedMs = Date.now();
      const result = await runTirionFix({
        bin: cfg.tirionBin,
        targetDir: cfg.targetDir,
        prompt,
        timeoutSeconds: cfg.tirionTimeoutSeconds
      });
      const durationMs = Date.now() - startedMs;
      const summary = (result.stdout || result.stderr || result.error || "").slice(0, 4000);
      const record = {
        ok: result.ok,
        exitCode: result.exitCode,
        signal: result.signal,
        timedOut: result.timedOut,
        error: result.error ?? null,
        durationMs,
        summary,
        stderrPreview: (result.stderr ?? "").slice(0, 2000),
        finishedAt: new Date().toISOString()
      };
      writeJson(tirionPath, record);
      logger.log(
        "TIRION",
        result.ok ? `Tirion finished the fix in ${durationMs}ms` : `Tirion failed: ${record.error}`,
        { exitCode: record.exitCode, durationMs }
      );
      logger.event("tirion.fix.finished", {
        cycleId,
        ok: record.ok,
        exitCode: record.exitCode,
        durationMs,
        timedOut: record.timedOut,
        error: record.error,
        summary: summary.slice(0, 500)
      });
      return {
        ok: record.ok,
        exitCode: record.exitCode,
        error: record.error,
        timedOut: record.timedOut,
        durationMs,
        summary: summary.slice(0, 800)
      };
    }
  });

  const verifyFix = tool({
    name: "verify_fix",
    description: "Re-run the target test suite with fresh seeds and timezones to verify the flakes are gone.",
    inputSchema: EMPTY_INPUT_SCHEMA,
    execute: async () => {
      const triage = readJsonIfExists(triagePath);
      if (!triage) throw new Error("No triage report exists; cannot verify a fix.");
      logger.log("VERIFY", `running ${cfg.verifyRounds} verification rounds with fresh seeds and timezones`);
      logger.event("verify.started", { cycleId, rounds: cfg.verifyRounds });

      const rounds = [];
      for (let index = 0; index < cfg.verifyRounds; index += 1) {
        const roundNumber = index + 1;
        const seed = cfg.verifySeeds[index];
        const timezone = cfg.verifyTimezones[index];
        const result = await runTestSuite({ targetDir: cfg.targetDir, seed, timezone });
        const record = {
          round: roundNumber,
          seed,
          timezone,
          ok: result.ok,
          passed: result.passed ?? 0,
          failed: result.failed ?? 0,
          tests: result.tests ?? [],
          error: result.error ?? null
        };
        writeJson(join(runDir, `verify-round-${roundNumber}.json`), record);
        rounds.push(record);
        logger.log(
          "VERIFY",
          result.ok ? `round ${roundNumber}/${cfg.verifyRounds}: ${record.passed} passed, ${record.failed} failed` : `round ${roundNumber}/${cfg.verifyRounds} could not run: ${record.error}`,
          { seed, timezone }
        );
      }

      const invalidRound = rounds.find((round) => !round.ok);
      const failureDetails = collectFailedTests(rounds.map((round) => ({ round: round.round, tests: round.tests })));
      const failures = failureDetails.map((failure) => failure.name);
      const ok = !invalidRound && failures.length === 0;
      const verify = {
        cycleId,
        ok,
        failures,
        failureDetails,
        roundsRun: rounds.length,
        invalidRoundError: invalidRound?.error ?? null,
        checkedAt: new Date().toISOString()
      };
      writeJson(verifyPath, verify);
      if (ok) logger.log("VERIFY", `verification passed across ${rounds.length} rounds`);
      else logger.log("VERIFY", "verification FAILED", { failures, invalidRoundError: verify.invalidRoundError ?? undefined });
      logger.event("verify.finished", { cycleId, ok, failures, roundsRun: rounds.length, invalidRoundError: verify.invalidRoundError });
      return { ok, failures, roundsRun: rounds.length };
    }
  });

  const checkSonarGate = tool({
    name: "check_sonar_gate",
    description: "Ask SonarQube for the project quality gate status. Only status OK allows a merge.",
    inputSchema: EMPTY_INPUT_SCHEMA,
    execute: async () => {
      logger.log("SONAR", "checking SonarQube quality gate", { host: cfg.sonarHostUrl, projectKey: cfg.sonarProjectKey });
      const gate = await checkQualityGate({
        hostUrl: cfg.sonarHostUrl,
        projectKey: cfg.sonarProjectKey,
        token: cfg.sonarToken,
        branch: cfg.sonarBranch,
        fetchImpl: cfg.sonarFetch ?? fetch
      });
      writeJson(gatePath, gate);
      const result = { status: gate.status, reason: gate.reason ?? null, conditions: gate.conditions ?? [] };
      logger.log("SONAR", `quality gate: ${gate.status}`, gate.reason ? { reason: gate.reason } : undefined);
      logger.event("sonar.gate.finished", {
        cycleId,
        status: gate.status,
        reason: gate.reason ?? null,
        projectKey: cfg.sonarProjectKey,
        conditions: result.conditions.map(({ metricKey, status }) => ({ metricKey, status }))
      });
      return result;
    }
  });

  const finalizeCycle = tool({
    name: "finalize_cycle",
    description: "Deterministic guard that merges only when verification passed and the SonarQube quality gate is OK.",
    inputSchema: EMPTY_INPUT_SCHEMA,
    execute: () => {
      const triage = readJsonIfExists(triagePath);
      let outcome;
      if (!triage) {
        cleanupFixBranch(cfg, branch, logger);
        outcome = { status: "no_triage", reason: "Scout did not record a triage report" };
      } else if (triage.flaky.length === 0) {
        outcome = { status: "nothing_to_do", reason: "No flaky tests detected in probe rounds" };
      } else {
        const tirion = readJsonIfExists(tirionPath);
        const verify = readJsonIfExists(verifyPath);
        const gate = readJsonIfExists(gatePath);
        outcome = decideOutcome({ cfg, branch, runDir, triage, tirion, verify, gate, cycleId, logger });
      }
      const fullOutcome = { cycleId, finishedAt: new Date().toISOString(), ...outcome };
      writeJson(outcomePath, fullOutcome);
      logger.log("FINALIZE", `cycle outcome: ${fullOutcome.status}`, fullOutcome.reason ? { reason: fullOutcome.reason } : { commit: fullOutcome.commit });
      logger.event("cycle.finalized", { ...fullOutcome });
      return fullOutcome;
    }
  });

  return {
    all: [runTestRound, recordTriage, tirionFix, verifyFix, checkSonarGate, finalizeCycle],
    runTestRound,
    recordTriage,
    tirionFix,
    verifyFix,
    checkSonarGate,
    finalizeCycle
  };
}
