import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safePathWithin } from "./safe-path.js";
import { fetchSonarOverview } from "./sonar.js";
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

const HANDLED_FINAL_STATUSES = ["merged", "pr_opened", "nothing_to_do", "blocked_by_quality_gate"];

function isCycleBoundary(event) {
  return Boolean(event.cycleId) && ["cycle.started", "cycle.finalized", "cycle.failed"].includes(event.event);
}

function countCycles(events) {
  const ids = new Set();
  for (const event of events) {
    if (isCycleBoundary(event)) ids.add(event.cycleId);
  }
  return ids.size;
}

function uniqueFlakyTests(triages) {
  const names = new Set();
  for (const triage of triages) {
    for (const name of triage.flaky ?? []) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function totalFailedTests(probes) {
  let total = 0;
  for (const probe of probes) total += probe.failed ?? 0;
  return total;
}

function finalizedWithStatus(finalized, status) {
  return finalized.filter((item) => item.status === status);
}

function summarizeEvents(events) {
  const triages = byEvent(events, "triage.recorded");
  const probes = byEvent(events, "probe.completed");
  const tirionFinishes = byEvent(events, "tirion.fix.finished");
  const verifies = byEvent(events, "verify.finished");
  const gates = byEvent(events, "sonar.gate.finished");
  const finalized = byEvent(events, "cycle.finalized");

  return {
    cycles: countCycles(events),
    probes: probes.length,
    probeFailedTests: totalFailedTests(probes),
    flakyTests: uniqueFlakyTests(triages),
    tirionAttempts: tirionFinishes.length,
    tirionOk: tirionFinishes.filter((item) => item.ok).length,
    verifyPassed: verifies.filter((item) => item.ok).length,
    verifyFailed: verifies.filter((item) => !item.ok).length,
    gateOk: gates.filter((item) => item.status === "OK").length,
    gateOther: gates.filter((item) => item.status !== "OK"),
    merged: finalizedWithStatus(finalized, "merged"),
    prOpened: finalizedWithStatus(finalized, "pr_opened"),
    nothingToDo: finalizedWithStatus(finalized, "nothing_to_do").length,
    blocked: finalizedWithStatus(finalized, "blocked_by_quality_gate"),
    otherProblems: finalized.filter((item) => !HANDLED_FINAL_STATUSES.includes(item.status)),
    resumes: byEvent(events, "workflow.resumed").length,
    cycleFailures: byEvent(events, "cycle.failed")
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

function codeList(names) {
  return names.map((name) => `\`${name}\``).join(", ");
}

function triageTimeline(event) {
  if (!event.flaky || event.flaky.length === 0) return null;
  return `flaky test(s) detected: ${codeList(event.flaky)}`;
}

function tirionTimeline(event) {
  const exitCode = event.exitCode ?? 0;
  return event.ok ? `Tirion finished the fix (exit ${exitCode})` : `Tirion fix failed: ${event.error ?? "unknown error"}`;
}

function verifyTimeline(event) {
  if (event.ok) return `verification passed across ${event.roundsRun ?? "?"} fresh rounds`;
  const failureSuffix = event.failures?.length ? `: ${event.failures.join(", ")}` : "";
  return `verification failed${failureSuffix}`;
}

function gateTimeline(event) {
  const reasonSuffix = event.reason ? ` (${event.reason})` : "";
  return `SonarQube quality gate: ${event.status}${reasonSuffix}`;
}

function finalizedTimeline(event) {
  if (event.status === "merged") return `merged fix after gate passed (commit \`${String(event.commit ?? "").slice(0, 7)}\`)`;
  if (event.status === "pr_opened") return `opened a pull request after gate passed: ${event.prUrl ?? "unknown"}`;
  if (event.status === "nothing_to_do") return null;
  if (event.status === "blocked_by_quality_gate") return "fix blocked by the quality gate - not merged";
  const reasonSuffix = event.reason ? ` (${event.reason})` : "";
  return `cycle ended: ${event.status}${reasonSuffix}`;
}

function resumedTimeline(event) {
  return `picked up interrupted work at step ${event.stepNumber ?? "?"} of ${event.totalSteps ?? "?"} (superstep ${event.superstep})`;
}

const TIMELINE_HANDLERS = {
  "triage.recorded": triageTimeline,
  "tirion.fix.finished": tirionTimeline,
  "verify.finished": verifyTimeline,
  "sonar.gate.finished": gateTimeline,
  "cycle.finalized": finalizedTimeline,
  "workflow.resumed": resumedTimeline,
  "cycle.failed": (event) => `cycle failed: ${event.error}`
};

function timelineText(event) {
  const handler = TIMELINE_HANDLERS[event.event];
  return typeof handler === "function" ? handler(event) : null;
}

function buildTimeline(events, limit = 40) {
  const entries = [];
  for (const event of events) {
    const text = timelineText(event);
    if (text) entries.push({ ts: event.ts ?? null, time: utcClock(event.ts), text });
  }
  if (entries.length <= limit) return entries;
  return [
    ...entries.slice(0, limit),
    { ts: null, time: null, text: `…and ${entries.length - limit} more event(s) in \`events.jsonl\``, truncated: true }
  ];
}

function buildProblems(summary, isDryRun) {
  const problems = [];
  for (const group of groupBy(summary.blocked, (item) => item.reason ?? "unknown reason")) {
    problems.push(`${group.items.length} cycle(s): fix blocked by the quality gate — ${group.key}`);
  }
  for (const group of groupBy(summary.otherProblems, (item) => `${item.status}: ${item.reason ?? "unknown reason"}`)) {
    problems.push(`${group.items.length} cycle(s): ${group.key}`);
  }
  for (const group of groupBy(summary.cycleFailures, (item) => item.error ?? "unknown error")) {
    problems.push(`${group.items.length} cycle(s): workflow failed — ${group.key}`);
  }
  if (summary.resumes > 0) {
    problems.push(`${summary.resumes} cycle(s) were interrupted mid-run and resumed from their last saved checkpoint.`);
  }
  if (isDryRun) {
    problems.push("This was a keyless dry run (scripted Scout/Fixer + demo stub), not a real unattended night shift.");
  }
  return problems;
}

const NOTHING_NEEDS_YOU = "Nothing — all clear.";

function sonarSnapshotItems(sonar) {
  const countText = (value, suffix = "") => (value === null || value === undefined ? "n/a" : `${value}${suffix}`);
  const text = (value) => (value === null || value === undefined || value === "" ? "n/a" : String(value));
  return [
    { label: "Quality gate", value: text(sonar.qualityGate) },
    { label: "Bugs", value: countText(sonar.bugs) },
    { label: "Vulnerabilities", value: countText(sonar.vulnerabilities) },
    { label: "Code smells", value: countText(sonar.codeSmells) },
    { label: "Coverage", value: countText(sonar.coverage, "%") },
    { label: "Duplicated lines", value: countText(sonar.duplicatedLinesDensity, "%") },
    { label: "Lines of code", value: countText(sonar.linesOfCode) },
    { label: "Maintainability rating", value: text(sonar.maintainabilityRating) },
    { label: "Reliability rating", value: text(sonar.reliabilityRating) },
    { label: "Security rating", value: text(sonar.securityRating) }
  ];
}

function buildNeedsYou(summary) {
  const lines = [];
  for (const group of groupBy(summary.blocked, (item) => item.reason ?? "unknown reason")) {
    lines.push(`${group.items.length} fix(es) blocked by the SonarQube quality gate — ${group.key}`);
  }
  for (const item of summary.prOpened) {
    lines.push(`Review and merge pull request: ${item.prUrl ?? "unknown"} (${item.cycleId ?? "unknown"})`);
  }
  for (const group of groupBy(summary.otherProblems, (item) => `${item.status}: ${item.reason ?? "unknown reason"}`)) {
    lines.push(`${group.items.length} cycle(s) need a look: ${group.key}`);
  }
  if (summary.cycleFailures.length > 0) {
    lines.push(`${summary.cycleFailures.length} cycle(s) failed before finishing — check \`nightshift.log\``);
  }
  if (lines.length === 0) lines.push(NOTHING_NEEDS_YOU);
  return lines;
}

/** Compute the structured morning report data once; shared by the Markdown and HTML renderers. */
export function buildMorningReportData(events, { shiftState, generatedAt = new Date().toISOString(), sonar } = {}) {
  const started = events.find((event) => event.event === "shift.started");
  const completed = events.findLast((event) => event.event === "shift.completed");
  const cycleStarted = events.find((event) => event.event === "cycle.started");
  const startedAt = shiftState?.startedAt ?? started?.ts ?? events[0]?.ts ?? generatedAt;
  const endedAt = shiftState?.completedAt ?? completed?.ts ?? events.at(-1)?.ts ?? generatedAt;
  const summary = summarizeEvents(events);
  const mode = describeMode(events);
  const isDryRun = mode.startsWith("keyless");

  return {
    generatedAt,
    shift: {
      id: shiftState?.shiftId ?? cycleStarted?.cycleId ?? "night-shift",
      startedAt,
      endedAt,
      startedText: utcDateTime(startedAt),
      endedText: utcDateTime(endedAt)
    },
    mode,
    isDryRun,
    durationText: formatDuration(Date.parse(endedAt) - Date.parse(startedAt)),
    summary,
    problems: buildProblems(summary, isDryRun),
    timeline: buildTimeline(events),
    needsYou: buildNeedsYou(summary),
    sonar: sonar ?? null
  };
}

function renderMorningReportMarkdown(data) {
  const { shift, summary, mode, durationText, generatedAt, problems, timeline, needsYou, sonar } = data;
  const lines = [];
  lines.push("# ☀️ Good morning — Night Shift report", "");
  lines.push(`**Shift:** \`${shift.id}\` · ${shift.startedText} UTC → ${shift.endedText} UTC (${durationText})`);
  lines.push(`**Mode:** ${mode}`, "");
  lines.push("Good morning. Here is what happened while you were asleep:", "");
  lines.push(`- **Test-suite probes:** ${summary.probes} round(s) across ${summary.cycles} cycle(s) — ${summary.flakyTests.length} flaky test(s) found`);
  const flakyText = summary.flakyTests.length > 0 ? codeList(summary.flakyTests) : "none detected";
  lines.push(`- **Flaky tests:** ${flakyText}`);
  lines.push(`- **Tirion fixes:** ${summary.tirionAttempts} handed to Tirion, ${summary.tirionOk} completed`);
  lines.push(`- **Verification:** ${summary.verifyPassed} passed, ${summary.verifyFailed} failed`);
  lines.push(`- **SonarQube quality gate:** ${summary.gateOk} OK, ${summary.gateOther.length} not OK`);
  lines.push(`- **Merged after passing the gate:** ${summary.merged.length}`);
  lines.push(`- **Pull requests opened for review:** ${summary.prOpened.length}`);
  lines.push(`- **Quiet cycles (no flaky tests):** ${summary.nothingToDo}`);
  if (summary.resumes > 0) {
    lines.push(`- **Resumed after interruption:** ${summary.resumes} time(s) — work continued from the last saved step`);
  }
  lines.push("");

  if (sonar?.available) {
    lines.push("## SonarQube Cloud snapshot", "");
    lines.push(...sonarSnapshotItems(sonar).map((item) => `- **${item.label}:** ${item.value}`));
    lines.push("");
  }

  lines.push("## What went wrong", "");
  if (problems.length === 0) lines.push("Nothing went wrong during this shift.");
  else lines.push(...problems.map((problem) => `- ${problem}`));
  lines.push("");

  lines.push("## Timeline (UTC)", "", ...timeline.map((entry) => (entry.truncated ? `- ${entry.text}` : `- **${entry.time}** — ${entry.text}`)), "");
  lines.push("## Needs you", "", ...needsYou.map((line) => (line === NOTHING_NEEDS_YOU ? `- ${line}` : `- [ ] ${line}`)), "");
  lines.push(`_Report generated at ${generatedAt} from \`events.jsonl\`._`, "");
  return lines.join("\n");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function inlineHtml(value) {
  return escapeHtml(value).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function qualityGateStatus(summary) {
  if (summary.gateOther.length > 0) return "Not OK";
  if (summary.gateOk > 0) return "OK";
  return "Not run";
}

function kpiCard(key, label, value, detail = "") {
  return `      <article class="kpi" data-kpi="${key}">
        <p class="kpi-label">${escapeHtml(label)}</p>
        <p class="kpi-value">${escapeHtml(value)}</p>
        ${detail ? `<p class="kpi-detail">${escapeHtml(detail)}</p>` : ""}
      </article>`;
}

function renderMorningReportHtml(data) {
  const { shift, summary, mode, isDryRun, durationText, generatedAt, problems, timeline, needsYou, sonar } = data;

  const modeClass = isDryRun ? "badge badge-dry" : "badge badge-live";
  const badges = [
    `<span class="${modeClass}">${inlineHtml(mode)}</span>`,
    isDryRun ? `<span class="badge badge-warning">⚠ Dry run — no real model was called</span>` : ""
  ].filter(Boolean).join("\n        ");

  const flakyDetail = summary.flakyTests.length > 0 ? summary.flakyTests.join(", ") : "none detected";
  const kpis = [
    kpiCard("cycles", "Cycles", summary.cycles, `${summary.cycleFailures.length} failed`),
    kpiCard("probes", "Probe rounds", summary.probes, `${summary.probeFailedTests} failed test(s) observed`),
    kpiCard("flaky-tests", "Flaky tests found", summary.flakyTests.length, flakyDetail),
    kpiCard("tirion-fixes", "Tirion fixes completed", summary.tirionOk, `${summary.tirionAttempts} handed to Tirion`),
    kpiCard("verification-passed", "Verification passed", summary.verifyPassed, `${summary.verifyFailed} failed`),
    kpiCard("quality-gate", "Quality gate status", qualityGateStatus(summary), `${summary.gateOk} OK · ${summary.gateOther.length} not OK`),
    kpiCard("merged-fixes", "Merged fixes", summary.merged.length, `${summary.blocked.length} blocked by the gate`),
    kpiCard("pull-requests-opened", "Pull requests opened", summary.prOpened.length, "awaiting human review"),
    kpiCard("quiet-cycles", "Quiet cycles", summary.nothingToDo, "no flaky tests")
  ].join("\n");

  const problemsHtml = problems.length === 0
    ? `<p class="empty">Nothing went wrong during this shift.</p>`
    : `<ul class="problems">
${problems.map((problem) => `        <li>${inlineHtml(problem)}</li>`).join("\n")}
      </ul>`;

  const timelineRows = timeline.length === 0
    ? `        <tr><td colspan="2" class="empty">No timeline events recorded.</td></tr>`
    : timeline
      .map((entry) => (entry.truncated
        ? `        <tr class="timeline-more"><td colspan="2">${inlineHtml(entry.text)}</td></tr>`
        : `        <tr><td class="time">${escapeHtml(entry.time)}</td><td>${inlineHtml(entry.text)}</td></tr>`))
      .join("\n");

  const needsYouHtml = needsYou.length === 1 && needsYou[0] === NOTHING_NEEDS_YOU
    ? `<p class="empty">${escapeHtml(needsYou[0])}</p>`
    : `<ul class="checklist">
${needsYou.map((line) => `        <li><input type="checkbox" disabled aria-label="To do"> <span>${inlineHtml(line)}</span></li>`).join("\n")}
      </ul>`;

  const sonarHtml = sonar?.available
    ? `

    <section aria-labelledby="sonar-title">
      <h2 id="sonar-title">SonarQube Cloud snapshot</h2>
      <div class="panel">
        <ul class="sonar-metrics">
${sonarSnapshotItems(sonar).map((item) => `          <li><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(item.value)}</li>`).join("\n")}
        </ul>
      </div>
    </section>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Night Shift — Morning Report</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f6fb;
      --card: #ffffff;
      --ink: #182032;
      --muted: #5c6780;
      --line: #dce2ee;
      --accent: #3557d6;
      --accent-soft: #e8edff;
      --warn: #8a4b00;
      --warn-bg: #fff1d6;
      --warn-line: #e0a94a;
      --ok: #1d6b42;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
    }
    .report { max-width: 1080px; margin: 0 auto; padding: 32px 20px 48px; }
    .hero {
      background: linear-gradient(135deg, #1d2c5e, #3557d6);
      color: #ffffff;
      border-radius: 16px;
      padding: 28px 30px;
      box-shadow: 0 12px 30px rgba(29, 44, 94, 0.18);
    }
    .hero .eyebrow {
      margin: 0 0 6px;
      font-size: 13px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      opacity: 0.78;
    }
    .hero h1 { margin: 0 0 12px; font-size: 28px; line-height: 1.2; }
    .shift-meta { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 0 0 16px; font-size: 14px; }
    .shift-meta code, .hero code { background: rgba(255, 255, 255, 0.16); border-radius: 4px; padding: 1px 6px; }
    .badges { display: flex; flex-wrap: wrap; gap: 8px; }
    .badge {
      display: inline-block;
      border-radius: 999px;
      padding: 4px 12px;
      font-size: 13px;
      font-weight: 600;
    }
    .badge-live { background: rgba(255, 255, 255, 0.16); color: #ffffff; }
    .badge-dry { background: rgba(255, 255, 255, 0.16); color: #ffffff; }
    .badge-warning { background: var(--warn-bg); color: var(--warn); border: 1px solid var(--warn-line); }
    .badge code { background: rgba(255, 255, 255, 0.16); border-radius: 4px; padding: 1px 5px; }
    section { margin-top: 26px; }
    h2 { font-size: 19px; margin: 0 0 12px; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 14px;
    }
    .kpi {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 16px 18px;
      box-shadow: 0 2px 8px rgba(24, 32, 50, 0.04);
    }
    .kpi-label { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
    .kpi-value { margin: 6px 0 4px; font-size: 28px; font-weight: 700; line-height: 1.1; }
    .kpi-detail { margin: 0; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
    .panel, .table-wrap, .checklist-panel {
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 16px 20px;
    }
    ul.problems { margin: 0; padding-left: 20px; }
    ul.problems li { margin: 4px 0; overflow-wrap: anywhere; }
    ul.sonar-metrics { margin: 0; padding-left: 20px; }
    ul.sonar-metrics li { margin: 4px 0; overflow-wrap: anywhere; }
    .empty { margin: 0; color: var(--muted); }
    .table-wrap { padding: 0; overflow-x: auto; }
    table.timeline { width: 100%; border-collapse: collapse; font-size: 14px; }
    table.timeline th, table.timeline td { text-align: left; padding: 10px 16px; border-bottom: 1px solid var(--line); vertical-align: top; }
    table.timeline th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); background: #f8faff; }
    table.timeline tr:last-child td { border-bottom: 0; }
    table.timeline td.time { width: 84px; white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 600; }
    table.timeline td { overflow-wrap: anywhere; }
    table.timeline tr.timeline-more td { color: var(--muted); font-style: italic; }
    ul.checklist { list-style: none; margin: 0; padding: 0; }
    ul.checklist li { display: flex; gap: 10px; align-items: flex-start; padding: 6px 0; overflow-wrap: anywhere; }
    ul.checklist input[type="checkbox"] { margin-top: 4px; accent-color: var(--accent); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; background: var(--accent-soft); border-radius: 4px; padding: 1px 5px; }
    .footer { margin-top: 28px; color: var(--muted); font-size: 13px; text-align: center; }
    .footer p { margin: 0; }
  </style>
</head>
<body>
  <main class="report">
    <header class="hero">
      <p class="eyebrow">Good morning — unattended shift digest</p>
      <h1>Night Shift — Morning Report</h1>
      <p class="shift-meta">
        <span>Shift <code>${escapeHtml(shift.id)}</code></span>
        <span>${escapeHtml(shift.startedText)} UTC → ${escapeHtml(shift.endedText)} UTC</span>
        <span>Duration: ${escapeHtml(durationText)}</span>
      </p>
      <div class="badges">
        ${badges}
      </div>
    </header>

    <section aria-labelledby="kpis-title">
      <h2 id="kpis-title">Shift at a glance</h2>
      <div class="kpi-grid">
${kpis}
      </div>
    </section>${sonarHtml}

    <section aria-labelledby="problems-title">
      <h2 id="problems-title">What went wrong</h2>
      <div class="panel">
        ${problemsHtml}
      </div>
    </section>

    <section aria-labelledby="timeline-title">
      <h2 id="timeline-title">Timeline (UTC)</h2>
      <div class="table-wrap">
        <table class="timeline">
          <thead>
            <tr><th scope="col">Time (UTC)</th><th scope="col">Event</th></tr>
          </thead>
          <tbody>
${timelineRows}
          </tbody>
        </table>
      </div>
    </section>

    <section aria-labelledby="needs-you-title">
      <h2 id="needs-you-title">Needs you</h2>
      <div class="checklist-panel">
        ${needsYouHtml}
      </div>
    </section>

    <footer class="footer">
      <p>Report generated at <span class="generated-at">${escapeHtml(generatedAt)}</span> from <code>events.jsonl</code>.</p>
    </footer>
  </main>
</body>
</html>
`;
}

/** Build the markdown morning report from the shift's event log. Pure and deterministic. */
export function buildMorningReport(events, options = {}) {
  return renderMorningReportMarkdown(buildMorningReportData(events, options));
}

/** Build a self-contained one-page HTML morning report. Pure and deterministic. */
export function buildMorningReportHtml(events, options = {}) {
  return renderMorningReportHtml(buildMorningReportData(events, options));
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

/** Read events.jsonl from logDir, write morning-report.md and morning-report.html, and optionally post. */
export async function generateMorningReport({ logDir, cfg, post = false, fetchImpl = fetch, generatedAt = new Date().toISOString(), sonar }) {
  const safeLogDir = safePathWithin(cfg?.runsDir ?? logDir, logDir, "report directory");
  if (!existsSync(join(safeLogDir, "events.jsonl"))) {
    throw new Error(`No events.jsonl found in ${safeLogDir}`);
  }
  const events = readJsonLines(join(safeLogDir, "events.jsonl"));
  const shiftState = readJsonIfExists(join(safeLogDir, "shift.json")) ?? { shiftId: safeLogDir.split("/").pop(), startedAt: events[0]?.ts };

  let sonarOverview = sonar;
  if (sonarOverview === undefined && cfg?.sonarToken) {
    try {
      sonarOverview = await fetchSonarOverview({
        hostUrl: cfg.sonarHostUrl,
        projectKey: cfg.sonarProjectKey,
        token: cfg.sonarToken,
        fetchImpl: cfg.sonarFetch ?? fetchImpl
      });
    } catch (error) {
      sonarOverview = { available: false, reason: error?.message ?? "SonarQube overview failed" };
    }
  }

  const data = buildMorningReportData(events, { shiftState, generatedAt, sonar: sonarOverview });
  const markdown = renderMorningReportMarkdown(data);
  const html = renderMorningReportHtml(data);
  const reportPath = join(safeLogDir, "morning-report.md");
  const htmlPath = join(safeLogDir, "morning-report.html");
  writeFileSync(reportPath, markdown);
  writeFileSync(htmlPath, html);

  const url = cfg?.morningReportWebhookUrl;
  const posted = post && url
    ? await postMorningReport({ url, markdown, fetchImpl })
    : { posted: false, reason: url ? "posting disabled" : "no webhook configured" };
  return { reportPath, htmlPath, markdown, html, posted: posted.posted, postReason: posted.posted ? null : posted.reason };
}
