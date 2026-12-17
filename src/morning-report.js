import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonIfExists, readJsonLines } from "./storage.js";

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0m";
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}

function utcClock(ts) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "??:??";
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
}

function utcDateTime(ts) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "unknown time";
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function groupBy(items, keyFn) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()].map(([key, itemsInGroup]) => ({ key, items: itemsInGroup }));
}

function byEvent(events, name) {
  return events.filter((event) => event.event === name);
}

function summarizeEvents(events) {
  const cycleIds = new Set();
  for (const event of events) {
    if (event.cycleId && ["cycle.started", "cycle.finalized", "cycle.failed"].includes(event.event)) {
      cycleIds.add(event.cycleId);
    }
  }

  const triages = byEvent(events, "triage.recorded");
  const flakyTests = [...new Set(triages.flatMap((triage) => triage.flaky ?? []))].sort();
  const probes = byEvent(events, "probe.completed");
  const tirionFinishes = byEvent(events, "tirion.fix.finished");
  const verifies = byEvent(events, "verify.finished");
  const gates = byEvent(events, "sonar.gate.finished");
  const finalized = byEvent(events, "cycle.finalized");
  const resumes = byEvent(events, "workflow.resumed");
  const cycleFailures = byEvent(events, "cycle.failed");

  return {
    cycles: cycleIds.size,
    probes: probes.length,
    probeFailedTests: probes.reduce((sum, probe) => sum + (probe.failed ?? 0), 0),
    flakyTests,
    tirionAttempts: tirionFinishes.length,
    tirionOk: tirionFinishes.filter((item) => item.ok).length,
    verifyPassed: verifies.filter((item) => item.ok).length,
    verifyFailed: verifies.filter((item) => !item.ok).length,
    gateOk: gates.filter((item) => item.status === "OK").length,
    gateOther: gates.filter((item) => item.status !== "OK"),
    merged: finalized.filter((item) => item.status === "merged"),
    nothingToDo: finalized.filter((item) => item.status === "nothing_to_do").length,
    blocked: finalized.filter((item) => item.status === "blocked_by_quality_gate"),
    otherProblems: finalized.filter((item) => !["merged", "nothing_to_do", "blocked_by_quality_gate"].includes(item.status)),
    resumes: resumes.length,
    cycleFailures
  };
}

function describeMode(events) {
  const started = events.find((event) => event.event === "shift.started");
  if (started) {
    if (!started.mode || started.mode === "keyless-scripted") return "keyless scripted dry run (no real model was called)";
    return `live model \`${started.mode}\``;
  }
  const cycleStarted = events.find((event) => event.event === "cycle.started");
  if (!cycleStarted) return "unknown mode";
  if (cycleStarted.mode === "live") return `live model \`${cycleStarted.model}\``;
  return "keyless scripted dry run (no real model was called)";
}

function timelineText(event) {
  switch (event.event) {
    case "triage.recorded":
      if (!event.flaky || event.flaky.length === 0) return null;
      return `flaky test(s) detected: ${event.flaky.map((name) => `\`${name}\``).join(", ")}`;
    case "tirion.fix.finished":
      return event.ok ? `Tirion finished the fix (exit ${event.exitCode ?? 0})` : `Tirion fix failed: ${event.error ?? "unknown error"}`;
    case "verify.finished":
      if (event.ok) return `verification passed across ${event.roundsRun ?? "?"} fresh rounds`;
      return `verification failed${event.failures?.length ? `: ${event.failures.join(", ")}` : ""}`;
    case "sonar.gate.finished":
      return `SonarQube quality gate: ${event.status}${event.reason ? ` (${event.reason})` : ""}`;
    case "cycle.finalized":
      if (event.status === "merged") return `merged fix after gate passed (commit \`${String(event.commit ?? "").slice(0, 7)}\`)`;
      if (event.status === "nothing_to_do") return null;
      if (event.status === "blocked_by_quality_gate") return "fix blocked by the quality gate - not merged";
      return `cycle ended: ${event.status}${event.reason ? ` (${event.reason})` : ""}`;
    case "workflow.resumed":
      return `picked up interrupted work at step ${event.stepNumber ?? "?"} of ${event.totalSteps ?? "?"} (superstep ${event.superstep})`;
    case "cycle.failed":
      return `cycle failed: ${event.error}`;
    default:
      return null;
  }
}

function buildTimeline(events, limit = 40) {
  const lines = [];
  for (const event of events) {
    const text = timelineText(event);
    if (text) lines.push(`- **${utcClock(event.ts)}** — ${text}`);
  }
  if (lines.length <= limit) return lines;
  return [...lines.slice(0, limit), `- …and ${lines.length - limit} more event(s) in \`events.jsonl\``];
}

function buildProblems(summary, isDryRun) {
  const problems = [];
  for (const group of groupBy(summary.blocked, (item) => item.reason ?? "unknown reason")) {
    problems.push(`- ${group.items.length} cycle(s): fix blocked by the quality gate — ${group.key}`);
  }
  for (const group of groupBy(summary.otherProblems, (item) => `${item.status}: ${item.reason ?? "unknown reason"}`)) {
    problems.push(`- ${group.items.length} cycle(s): ${group.key}`);
  }
  for (const group of groupBy(summary.cycleFailures, (item) => item.error ?? "unknown error")) {
    problems.push(`- ${group.items.length} cycle(s): workflow failed — ${group.key}`);
  }
  if (summary.resumes > 0) {
    problems.push(`- ${summary.resumes} cycle(s) were interrupted mid-run and resumed from their last saved checkpoint.`);
  }
  if (isDryRun) {
    problems.push("- This was a keyless dry run (scripted Scout/Fixer + demo stub), not a real unattended night shift.");
  }
  return problems;
}

function buildNeedsYou(summary) {
  const lines = [];
  for (const group of groupBy(summary.blocked, (item) => item.reason ?? "unknown reason")) {
    lines.push(`- [ ] ${group.items.length} fix(es) blocked by the SonarQube quality gate — ${group.key}`);
  }
  for (const group of groupBy(summary.otherProblems, (item) => `${item.status}: ${item.reason ?? "unknown reason"}`)) {
    lines.push(`- [ ] ${group.items.length} cycle(s) need a look: ${group.key}`);
  }
  if (summary.cycleFailures.length > 0) {
    lines.push(`- [ ] ${summary.cycleFailures.length} cycle(s) failed before finishing — check \`nightshift.log\``);
  }
  if (lines.length === 0) lines.push("- Nothing — all clear.");
  return lines;
}

/** Build the markdown morning report from the shift's event log. Pure and deterministic. */
export function buildMorningReport(events, { shiftState, generatedAt = new Date().toISOString() } = {}) {
  const started = events.find((event) => event.event === "shift.started");
  const completed = events.findLast((event) => event.event === "shift.completed");
  const cycleStarted = events.find((event) => event.event === "cycle.started");
  const startedAt = shiftState?.startedAt ?? started?.ts ?? events[0]?.ts ?? generatedAt;
  const endedAt = shiftState?.completedAt ?? completed?.ts ?? events.at(-1)?.ts ?? generatedAt;
  const summary = summarizeEvents(events);
  const mode = describeMode(events);
  const isDryRun = mode.startsWith("keyless");

  const lines = [];
  lines.push("# ☀️ Good morning — Night Shift report", "");
  lines.push(`**Shift:** \`${shiftState?.shiftId ?? cycleStarted?.cycleId ?? "night-shift"}\` · ${utcDateTime(startedAt)} UTC → ${utcDateTime(endedAt)} UTC (${formatDuration(Date.parse(endedAt) - Date.parse(startedAt))})`);
  lines.push(`**Mode:** ${mode}`, "");
  lines.push("Good morning. Here is what happened while you were asleep:", "");
  lines.push(`- **Test-suite probes:** ${summary.probes} round(s) across ${summary.cycles} cycle(s) — ${summary.flakyTests.length} flaky test(s) found`);
  lines.push(`- **Flaky tests:** ${summary.flakyTests.length > 0 ? summary.flakyTests.map((name) => `\`${name}\``).join(", ") : "none detected"}`);
  lines.push(`- **Tirion fixes:** ${summary.tirionAttempts} handed to Tirion, ${summary.tirionOk} completed`);
  lines.push(`- **Verification:** ${summary.verifyPassed} passed, ${summary.verifyFailed} failed`);
  lines.push(`- **SonarQube quality gate:** ${summary.gateOk} OK, ${summary.gateOther.length} not OK`);
  lines.push(`- **Merged after passing the gate:** ${summary.merged.length}`);
  lines.push(`- **Quiet cycles (no flaky tests):** ${summary.nothingToDo}`);
  if (summary.resumes > 0) {
    lines.push(`- **Resumed after interruption:** ${summary.resumes} time(s) — work continued from the last saved step`);
  }
  lines.push("");

  const problems = buildProblems(summary, isDryRun);
  lines.push("## What went wrong", "");
  if (problems.length === 0) lines.push("Nothing went wrong during this shift.");
  else lines.push(...problems);
  lines.push("");

  lines.push("## Timeline (UTC)", "", ...buildTimeline(events), "");
  lines.push("## Needs you", "", ...buildNeedsYou(summary), "");
  lines.push(`_Report generated at ${generatedAt} from \`events.jsonl\`._`, "");
  return lines.join("\n");
}

/** Post the report to a Slack or Discord incoming webhook (both payload keys are included). */
export async function postMorningReport({ url, markdown, fetchImpl = fetch }) {
  if (!url) return { posted: false, reason: "no webhook configured" };
  const text = markdown.length > 1900 ? `${markdown.slice(0, 1890)}\n…` : markdown;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, content: text })
    });
    if (!response.ok) return { posted: false, reason: `webhook returned HTTP ${response.status}` };
    return { posted: true };
  } catch (error) {
    return { posted: false, reason: error.message };
  }
}

/** Read events.jsonl from logDir, write morning-report.md, and optionally post it. */
export async function generateMorningReport({ logDir, cfg, post = false, fetchImpl = fetch, generatedAt = new Date().toISOString() }) {
  if (!existsSync(join(logDir, "events.jsonl"))) {
    throw new Error(`No events.jsonl found in ${logDir}`);
  }
  const events = readJsonLines(join(logDir, "events.jsonl"));
  const shiftState = readJsonIfExists(join(logDir, "shift.json")) ?? { shiftId: logDir.split("/").pop(), startedAt: events[0]?.ts };
  const markdown = buildMorningReport(events, { shiftState, generatedAt });
  const reportPath = join(logDir, "morning-report.md");
  writeFileSync(reportPath, markdown);

  const url = cfg?.morningReportWebhookUrl;
  const posted = post && url
    ? await postMorningReport({ url, markdown, fetchImpl })
    : { posted: false, reason: url ? "posting disabled" : "no webhook configured" };
  return { reportPath, markdown, posted: posted.posted, postReason: posted.posted ? null : posted.reason };
}
