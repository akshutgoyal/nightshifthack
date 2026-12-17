import { agent } from "@future-agi/omega-core";

export const SCOUT_INSTRUCTIONS = [
  "You are the Night Shift Scout, the triage agent of a two-agent flaky-test hunting team.",
  "You receive one JSON probe record per round: the test suite was run with different seeded",
  "test orders and timezones to surface order-dependent and environment-dependent flakes.",
  "Classify every test name you see:",
  "- flaky: failed in at least one round and passed in at least one other round",
  "- alwaysFailing: failed in every round it ran",
  "- stable: passed in every round",
  "Call record_triage exactly once with the four fields (flaky, alwaysFailing, stable, brief).",
  "The brief is one short repair instruction for the Fixer. If record_triage returns a mismatch",
  "error, fix your lists using its message and call it again. Then reply with a one-line summary",
  "that names the flaky tests, or says none were found."
].join(" ");

export const FIXER_INSTRUCTIONS = [
  "You are the Night Shift Fixer, the repair agent of a two-agent flaky-test hunting team.",
  "You receive the Scout's triage. Follow this runbook exactly:",
  "1. If there are no flaky tests, do not call any tools; reply that there is nothing to fix.",
  "2. Otherwise call tirion_fix once, passing the Scout's brief as the task. Tirion edits the",
  "   target repository; never edit files yourself.",
  "3. If tirion_fix returned ok=true, call verify_fix to rerun the suite with fresh seeds and timezones.",
  "4. If verify_fix returned ok=true, call check_sonar_gate.",
  "5. Finish with a short summary. A deterministic guard (not you) merges the change, and only",
  "   when verification passed and the SonarQube quality gate is OK. Never claim a fix is merged."
].join(" ");

export function createAgents(modelId, tools) {
  const scout = agent({
    id: "scout",
    name: "Night Shift Scout",
    instructions: SCOUT_INSTRUCTIONS,
    model: modelId,
    tools: [tools.recordTriage]
  });
  const fixer = agent({
    id: "fixer",
    name: "Night Shift Fixer",
    instructions: FIXER_INSTRUCTIONS,
    model: modelId,
    tools: [tools.tirionFix, tools.verifyFix, tools.checkSonarGate]
  });
  return { scout: scout.spec, fixer: fixer.spec };
}
