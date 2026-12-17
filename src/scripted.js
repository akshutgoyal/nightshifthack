import { join } from "node:path";
import { toolOutputs } from "@future-agi/omega-core/testing";
import { classifyProbeRounds } from "./flake-detector.js";
import { readNumberedJsonFiles } from "./rounds.js";
import { readJsonIfExists } from "./storage.js";

function scoutTurn(request, runDir) {
  const outputs = toolOutputs(request);
  if (outputs.length === 0) {
    const rounds = readNumberedJsonFiles(runDir, "round").map((round) => ({ round: round.round, tests: round.tests ?? [] }));
    const classification = classifyProbeRounds(rounds);
    const brief = classification.flaky.length > 0
      ? `Stabilize these flaky tests: ${classification.flaky.join(", ")}.`
      : "No flaky tests were detected; nothing to repair.";
    return {
      content: "",
      toolCalls: [{
        id: "scout-triage",
        name: "record_triage",
        arguments: {
          flaky: classification.flaky,
          alwaysFailing: classification.alwaysFailing,
          stable: classification.stable,
          brief
        }
      }]
    };
  }
  const triage = readJsonIfExists(join(runDir, "triage.json"));
  if (!triage) {
    // record_triage rejected the first attempt (should not happen with canonical lists); return a message.
    const last = outputs.at(-1);
    return { content: `Triage was rejected: ${last?.output?.error ?? "unknown error"}.` };
  }
  const flakyText = triage.flaky.length > 0 ? triage.flaky.join(", ") : "none";
  return { content: `Triage complete — flaky: ${flakyText}; always failing: ${triage.alwaysFailing.join(", ") || "none"}; stable: ${triage.stable.length}. Handing off to Fixer.` };
}

function fixerTurn(request, runDir) {
  const triage = readJsonIfExists(join(runDir, "triage.json"));
  if (!triage) {
    return { content: "No triage report was recorded, so there is nothing to fix. Stopping." };
  }
  if (triage.flaky.length === 0) {
    return { content: "No flaky tests were detected in this cycle. Nothing to fix; clocking out." };
  }

  const outputs = toolOutputs(request);
  const latest = (name) => outputs.findLast((output) => output.name === name)?.output;

  if (!latest("tirion_fix")) {
    return { content: "", toolCalls: [{ id: "fix-tirion", name: "tirion_fix", arguments: { task: triage.brief } }] };
  }
  const fix = latest("tirion_fix");
  if (!fix?.ok) {
    return { content: `Tirion could not complete the fix (${fix?.error ?? "unknown error"}). Stopping without merging.` };
  }
  if (!latest("verify_fix")) {
    return { content: "", toolCalls: [{ id: "fix-verify", name: "verify_fix", arguments: {} }] };
  }
  const verify = latest("verify_fix");
  if (!verify?.ok) {
    const failures = verify?.failures ?? [];
    const failureSuffix = failures.length > 0 ? ` (${failures.join(", ")})` : "";
    return { content: `Verification failed${failureSuffix}. Not sending this fix to the quality gate.` };
  }
  if (!latest("check_sonar_gate")) {
    return { content: "", toolCalls: [{ id: "fix-sonar", name: "check_sonar_gate", arguments: {} }] };
  }
  const gate = latest("check_sonar_gate");
  if (gate?.status === "OK") {
    return { content: "Tirion's fix passed fresh verification rounds and the SonarQube quality gate is OK. Ready for the merge guard." };
  }
  const reasonSuffix = gate?.reason ? ` (${gate.reason})` : "";
  return { content: `Tirion's fix passed verification, but the SonarQube quality gate is ${gate?.status ?? "unknown"}${reasonSuffix}. The merge will be blocked.` };
}

/** Build the keyless scripted model dispatcher for one cycle run directory. */
export function createScriptedDispatch(runDir) {
  return (request) => {
    const agentId = request.agent?.id;
    if (agentId === "scout") return scoutTurn(request, runDir);
    if (agentId === "fixer") return fixerTurn(request, runDir);
    throw new Error(`No scripted turn for agent ${agentId}`);
  };
}
