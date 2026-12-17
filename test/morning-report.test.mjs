import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildMorningReport, buildMorningReportData, buildMorningReportHtml, formatDuration, generateMorningReport, postMorningReport } from "../src/morning-report.js";

const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix));

test("formatDuration renders hours, minutes and seconds", () => {
  assert.equal(formatDuration(6 * 3_600_000 + 2 * 60_000), "6h 02m");
  assert.equal(formatDuration(60_000 * 5), "5m");
  assert.equal(formatDuration(12_000), "12s");
  assert.equal(formatDuration(-1), "0m");
  assert.equal(formatDuration(Number.NaN), "0m");
});

test("buildMorningReport summarizes a full live shift and includes every key event", () => {
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", hours: 6, mode: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "cycle-001", mode: "live", model: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:02.000Z", event: "probe.completed", cycleId: "cycle-001", failed: 0 },
    { ts: "2026-12-17T22:00:03.000Z", event: "probe.completed", cycleId: "cycle-001", failed: 2 },
    { ts: "2026-12-17T22:00:04.000Z", event: "triage.recorded", cycleId: "cycle-001", flaky: ["a flaky", "b flaky"] },
    { ts: "2026-12-17T22:00:05.000Z", event: "tirion.fix.finished", cycleId: "cycle-001", ok: true, exitCode: 0 },
    { ts: "2026-12-17T22:00:06.000Z", event: "verify.finished", cycleId: "cycle-001", ok: true, failures: [], roundsRun: 3 },
    { ts: "2026-12-17T22:00:07.000Z", event: "sonar.gate.finished", cycleId: "cycle-001", status: "OK" },
    { ts: "2026-12-17T22:00:08.000Z", event: "cycle.finalized", cycleId: "cycle-001", status: "merged", commit: "abcdef1234567890" },
    { ts: "2026-12-17T22:00:09.000Z", event: "cycle.completed", cycleId: "cycle-001", status: "merged" },
    { ts: "2026-12-17T22:15:00.000Z", event: "cycle.started", cycleId: "cycle-002", mode: "live", model: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:15:05.000Z", event: "triage.recorded", cycleId: "cycle-002", flaky: [] },
    { ts: "2026-12-17T22:15:06.000Z", event: "cycle.finalized", cycleId: "cycle-002", status: "nothing_to_do" },
    { ts: "2026-12-17T22:30:00.000Z", event: "workflow.resumed", cycleId: "cycle-003", superstep: 4, stepNumber: 6, totalSteps: 8 },
    { ts: "2026-12-17T22:30:01.000Z", event: "cycle.finalized", cycleId: "cycle-003", status: "blocked_by_quality_gate", reason: "SONAR_TOKEN is not configured" },
    { ts: "2026-12-17T22:45:00.000Z", event: "cycle.failed", cycleId: "cycle-004", error: "model timeout" },
    { ts: "2026-12-18T04:00:00.000Z", event: "shift.completed", cyclesCompleted: 3 }
  ];
  const shiftState = {
    shiftId: "shift-2026-12-17-220000",
    startedAt: "2026-12-17T22:00:00.000Z",
    completedAt: "2026-12-18T04:00:00.000Z"
  };
  const report = buildMorningReport(events, { shiftState, generatedAt: "2026-12-18T04:00:05.000Z" });

  assert.match(report, /^# ☀️ Good morning — Night Shift report/);
  assert.match(report, /2026-12-17 22:00 UTC → 2026-12-18 04:00 UTC \(6h 00m\)/);
  assert.match(report, /\*\*Mode:\*\* live model `google:gemini-3\.5-flash`/);
  assert.match(report, /Test-suite probes:\*\* 2 round\(s\) across 4 cycle\(s\) — 2 flaky test\(s\) found/);
  assert.match(report, /Flaky tests:\*\* `a flaky`, `b flaky`/);
  assert.match(report, /Tirion fixes:\*\* 1 handed to Tirion, 1 completed/);
  assert.match(report, /Verification:\*\* 1 passed, 0 failed/);
  assert.match(report, /SonarQube quality gate:\*\* 1 OK, 0 not OK/);
  assert.match(report, /Merged after passing the gate:\*\* 1/);
  assert.match(report, /Quiet cycles \(no flaky tests\):\*\* 1/);
  assert.match(report, /Resumed after interruption:\*\* 1 time\(s\)/);
  assert.match(report, /blocked by the quality gate — SONAR_TOKEN is not configured/);
  assert.match(report, /workflow failed — model timeout/);
  assert.match(report, /interrupted mid-run and resumed/);
  assert.match(report, /\*\*22:00\*\* — flaky test\(s\) detected: `a flaky`, `b flaky`/);
  assert.match(report, /\*\*22:00\*\* — Tirion finished the fix \(exit 0\)/);
  assert.match(report, /\*\*22:00\*\* — verification passed across 3 fresh rounds/);
  assert.match(report, /\*\*22:00\*\* — SonarQube quality gate: OK/);
  assert.match(report, /\*\*22:00\*\* — merged fix after gate passed \(commit `abcdef1`\)/);
  assert.match(report, /\*\*22:30\*\* — picked up interrupted work at step 6 of 8/);
  assert.match(report, /\*\*22:45\*\* — cycle failed: model timeout/);
  assert.match(report, /- \[ \] 1 fix\(es\) blocked by the SonarQube quality gate/);
  assert.match(report, /- \[ \] 1 cycle\(s\) failed before finishing/);
  assert.match(report, /Report generated at 2026-12-18T04:00:05\.000Z/);
  assert.equal(report.includes("keyless dry run"), false);
});

test("buildMorningReport is honest about problem details and group counts", () => {
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "cycle.started", cycleId: "c1", mode: "keyless-scripted", model: "nightshift-scripted" },
    { ts: "2026-12-17T22:00:01.000Z", event: "tirion.fix.finished", cycleId: "c1", ok: false, error: "Tirion exited with code 7" },
    { ts: "2026-12-17T22:00:02.000Z", event: "verify.finished", cycleId: "c1", ok: false, failures: ["x", "y"] },
    { ts: "2026-12-17T22:00:03.000Z", event: "sonar.gate.finished", cycleId: "c1", status: "ERROR" },
    { ts: "2026-12-17T22:00:04.000Z", event: "cycle.finalized", cycleId: "c1", status: "fix_failed", reason: "Tirion exited with code 7" },
    { ts: "2026-12-17T22:00:05.000Z", event: "cycle.finalized", cycleId: "c2", status: "fix_failed", reason: "Tirion exited with code 7" },
    { ts: "2026-12-17T22:00:06.000Z", event: "cycle.finalized", cycleId: "c3", status: "verify_failed", reason: "Tests still failing after fix: x, y" },
    { ts: "2026-12-17T22:00:07.000Z", event: "cycle.finalized", cycleId: "c4", status: "blocked_by_quality_gate", reason: "gate is red" },
    { ts: "2026-12-17T22:00:08.000Z", event: "cycle.finalized", cycleId: "c5", status: "blocked_by_quality_gate", reason: "gate is red" },
    { ts: "2026-12-17T22:00:09.000Z", event: "cycle.finalized", cycleId: "c6", status: "merge_failed" }
  ];
  const shiftState = { shiftId: "s", startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-17T22:10:00.000Z" };
  const report = buildMorningReport(events, { shiftState, generatedAt: "2026-12-17T22:10:01.000Z" });

  assert.match(report, /\*\*Mode:\*\* keyless scripted dry run/);
  assert.match(report, /- 2 cycle\(s\): fix blocked by the quality gate — gate is red/);
  assert.match(report, /- 2 cycle\(s\): fix_failed: Tirion exited with code 7/);
  assert.match(report, /- 1 cycle\(s\): verify_failed: Tests still failing after fix: x, y/);
  assert.match(report, /- 1 cycle\(s\): merge_failed: unknown reason/);
  assert.match(report, /This was a keyless dry run/);
  assert.match(report, /Tirion fix failed: Tirion exited with code 7/);
  assert.match(report, /verification failed: x, y/);
  assert.match(report, /cycle ended: fix_failed \(Tirion exited with code 7\)/);
  assert.match(report, /- \[ \] 2 fix\(es\) blocked by the SonarQube quality gate — gate is red/);
  assert.match(report, /- \[ \] 2 cycle\(s\) need a look: fix_failed: Tirion exited with code 7/);
});

test("buildMorningReport handles empty and quiet logs, and truncates long timelines", () => {
  const empty = buildMorningReport([], { generatedAt: "2026-12-17T00:00:00.000Z" });
  assert.match(empty, /\*\*Mode:\*\* unknown mode/);
  assert.match(empty, /Nothing went wrong during this shift\./);
  assert.match(empty, /- Nothing — all clear\./);

  const quiet = buildMorningReport(
    [
      { ts: "2026-12-17T22:00:00.000Z", event: "cycle.started", cycleId: "c1", mode: "live", model: "openai:gpt-4o-mini" },
      { ts: "2026-12-17T22:00:01.000Z", event: "cycle.finalized", cycleId: "c1", status: "nothing_to_do" }
    ],
    { shiftState: { startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-17T22:05:00.000Z" }, generatedAt: "2026-12-17T22:05:01.000Z" }
  );
  assert.match(quiet, /\*\*Mode:\*\* live model `openai:gpt-4o-mini`/);
  assert.match(quiet, /\(5m\)/);
  assert.match(quiet, /Flaky tests:\*\* none detected/);
  assert.match(quiet, /- Nothing — all clear\./);

  const noisy = Array.from({ length: 45 }, (_, index) => ({
    ts: new Date(Date.parse("2026-12-17T22:00:00.000Z") + index * 1000).toISOString(),
    event: "triage.recorded",
    cycleId: `c${index}`,
    flaky: ["t"]
  }));
  const truncated = buildMorningReport(noisy, { generatedAt: "2026-12-17T23:00:00.000Z" });
  assert.match(truncated, /…and 5 more event\(s\) in `events\.jsonl`/);
});

test("postMorningReport posts to Slack/Discord webhooks and handles failures", async () => {
  assert.deepEqual(await postMorningReport({ url: "", markdown: "hi" }), { posted: false, reason: "no webhook configured" });

  let captured;
  const ok = await postMorningReport({
    url: "https://hooks.example.com/test",
    markdown: "x".repeat(2500),
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return { ok: true };
    }
  });
  assert.deepEqual(ok, { posted: true });
  assert.equal(captured.url, "https://hooks.example.com/test");
  assert.equal(captured.init.method, "POST");
  const body = JSON.parse(captured.init.body);
  assert.ok(body.text.length <= 1900);
  assert.equal(body.content, body.text);

  const short = await postMorningReport({
    url: "https://hooks.example.com/test",
    markdown: "short",
    fetchImpl: async () => ({ ok: true })
  });
  assert.equal(short.posted, true);

  const httpError = await postMorningReport({
    url: "https://hooks.example.com/test",
    markdown: "hi",
    fetchImpl: async () => ({ ok: false, status: 429 })
  });
  assert.deepEqual(httpError, { posted: false, reason: "webhook returned HTTP 429" });

  const network = await postMorningReport({
    url: "https://hooks.example.com/test",
    markdown: "hi",
    fetchImpl: async () => { throw new Error("dns failure"); }
  });
  assert.deepEqual(network, { posted: false, reason: "dns failure" });
});

test("generateMorningReport writes morning-report.md and optionally posts", async () => {
  const dir = tempDir("ns-report-");
  await assert.rejects(() => generateMorningReport({ logDir: dir, cfg: {} }), /No events\.jsonl/);

  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" },
    { ts: "2026-12-17T22:00:01.000Z", event: "shift.completed" }
  ];
  writeFileSync(join(dir, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  writeFileSync(join(dir, "shift.json"), JSON.stringify({ shiftId: "shift-x", startedAt: events[0].ts, completedAt: events[1].ts }));

  const noPost = await generateMorningReport({
    logDir: dir,
    cfg: { morningReportWebhookUrl: "https://hooks.example.com/hook" },
    post: false,
    generatedAt: "2026-12-17T22:00:02.000Z"
  });
  assert.equal(existsSync(noPost.reportPath), true);
  assert.equal(noPost.posted, false);
  assert.equal(noPost.postReason, "posting disabled");
  assert.equal(readFileSync(noPost.reportPath, "utf8"), noPost.markdown);
  assert.match(noPost.markdown, /shift-x/);
  assert.equal(readFileSync(noPost.htmlPath, "utf8"), noPost.html);
  assert.match(noPost.html, /shift-x/);

  const withPost = await generateMorningReport({
    logDir: dir,
    cfg: { morningReportWebhookUrl: "https://hooks.example.com/hook" },
    post: true,
    fetchImpl: async () => ({ ok: true }),
    generatedAt: "2026-12-17T22:00:03.000Z"
  });
  assert.equal(withPost.posted, true);
  assert.equal(withPost.postReason, null);

  const noWebhook = await generateMorningReport({ logDir: dir, cfg: {}, post: true, generatedAt: "2026-12-17T22:00:04.000Z" });
  assert.equal(noWebhook.posted, false);
  assert.equal(noWebhook.postReason, "no webhook configured");

  const failedPost = await generateMorningReport({
    logDir: dir,
    cfg: { morningReportWebhookUrl: "https://hooks.example.com/bad" },
    post: true,
    fetchImpl: async () => ({ ok: false, status: 500 }),
    generatedAt: "2026-12-17T22:00:05.000Z"
  });
  assert.equal(failedPost.posted, false);
  assert.equal(failedPost.postReason, "webhook returned HTTP 500");

  assert.equal(existsSync(noPost.htmlPath), true);
  assert.equal(noPost.htmlPath, join(dir, "morning-report.html"));
  assert.match(readFileSync(noPost.htmlPath, "utf8"), /Night Shift — Morning Report/);
});

test("buildMorningReportData exposes the shared structured report data", () => {
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "c1", mode: "live", model: "m" },
    { ts: "2026-12-17T22:00:02.000Z", event: "triage.recorded", cycleId: "c1", flaky: ["t1"] },
    { ts: "2026-12-17T22:00:03.000Z", event: "tirion.fix.finished", cycleId: "c1", ok: true, exitCode: 0 },
    { ts: "2026-12-17T22:00:04.000Z", event: "verify.finished", cycleId: "c1", ok: true, roundsRun: 3 },
    { ts: "2026-12-17T22:00:05.000Z", event: "sonar.gate.finished", cycleId: "c1", status: "OK" },
    { ts: "2026-12-17T22:00:06.000Z", event: "cycle.finalized", cycleId: "c1", status: "merged", commit: "abcdef1234567890" }
  ];
  const shiftState = { shiftId: "shift-data", startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-18T04:00:00.000Z" };
  const data = buildMorningReportData(events, { shiftState, generatedAt: "2026-12-18T04:00:05.000Z" });

  assert.equal(data.generatedAt, "2026-12-18T04:00:05.000Z");
  assert.deepEqual(data.shift, {
    id: "shift-data",
    startedAt: "2026-12-17T22:00:00.000Z",
    endedAt: "2026-12-18T04:00:00.000Z",
    startedText: "2026-12-17 22:00",
    endedText: "2026-12-18 04:00"
  });
  assert.equal(data.mode, "keyless scripted dry run (no real model was called)");
  assert.equal(data.isDryRun, true);
  assert.equal(data.durationText, "6h 00m");
  assert.equal(data.summary.cycles, 1);
  assert.deepEqual(data.summary.flakyTests, ["t1"]);
  assert.equal(data.summary.tirionOk, 1);
  assert.equal(data.summary.verifyPassed, 1);
  assert.equal(data.summary.gateOk, 1);
  assert.equal(data.summary.merged.length, 1);
  assert.ok(data.problems.some((problem) => problem.includes("keyless dry run")));
  assert.equal(data.timeline.length, 5);
  assert.ok(data.needsYou.length >= 1);

  const html = buildMorningReportHtml(events, { shiftState, generatedAt: "2026-12-18T04:00:05.000Z" });
  assert.equal(typeof html, "string");
  assert.match(html, /^<!DOCTYPE html>/);
});

test("buildMorningReportHtml renders KPIs, timeline, problems, needs-you and a live badge", () => {
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "cycle-001", mode: "live", model: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:02.000Z", event: "probe.completed", cycleId: "cycle-001", failed: 2 },
    { ts: "2026-12-17T22:00:03.000Z", event: "probe.completed", cycleId: "cycle-001", failed: 1 },
    { ts: "2026-12-17T22:00:04.000Z", event: "triage.recorded", cycleId: "cycle-001", flaky: ["a flaky", "b flaky"] },
    { ts: "2026-12-17T22:00:05.000Z", event: "tirion.fix.finished", cycleId: "cycle-001", ok: true, exitCode: 0 },
    { ts: "2026-12-17T22:00:06.000Z", event: "verify.finished", cycleId: "cycle-001", ok: true, failures: [], roundsRun: 3 },
    { ts: "2026-12-17T22:00:07.000Z", event: "sonar.gate.finished", cycleId: "cycle-001", status: "OK" },
    { ts: "2026-12-17T22:00:08.000Z", event: "cycle.finalized", cycleId: "cycle-001", status: "merged", commit: "abcdef1234567890" },
    { ts: "2026-12-17T22:15:00.000Z", event: "cycle.started", cycleId: "cycle-002", mode: "live", model: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:15:06.000Z", event: "cycle.finalized", cycleId: "cycle-002", status: "nothing_to_do" },
    { ts: "2026-12-17T22:30:01.000Z", event: "cycle.finalized", cycleId: "cycle-003", status: "blocked_by_quality_gate", reason: "gate is red" },
    { ts: "2026-12-17T22:45:00.000Z", event: "cycle.failed", cycleId: "cycle-004", error: "model timeout" }
  ];
  const shiftState = { shiftId: "shift-2026-12-17-220000", startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-18T04:00:00.000Z" };
  const html = buildMorningReportHtml(events, { shiftState, generatedAt: "2026-12-18T04:00:05.000Z" });

  assert.match(html, /<title>Night Shift — Morning Report<\/title>/);
  assert.match(html, /<style>/);
  assert.equal(/<script\b/i.test(html), false);
  assert.equal(/https?:\/\//i.test(html), false);
  assert.match(html, /shift-2026-12-17-220000/);
  assert.match(html, /2026-12-17 22:00 UTC → 2026-12-18 04:00 UTC/);
  assert.match(html, /6h 00m/);
  assert.match(html, /live model/);
  assert.match(html, /google:gemini-3\.5-flash/);
  assert.equal(html.includes("Dry run"), false);

  // KPI cards carry the computed values.
  assert.match(html, /data-kpi="cycles"[\s\S]*?<p class="kpi-value">4<\/p>/);
  assert.match(html, /data-kpi="probes"[\s\S]*?<p class="kpi-value">2<\/p>/);
  assert.match(html, /data-kpi="flaky-tests"[\s\S]*?<p class="kpi-value">2<\/p>/);
  assert.match(html, /data-kpi="tirion-fixes"[\s\S]*?<p class="kpi-value">1<\/p>/);
  assert.match(html, /data-kpi="verification-passed"[\s\S]*?<p class="kpi-value">1<\/p>/);
  assert.match(html, /data-kpi="quality-gate"[\s\S]*?<p class="kpi-value">OK<\/p>/);
  assert.match(html, /data-kpi="merged-fixes"[\s\S]*?<p class="kpi-value">1<\/p>/);
  assert.match(html, /data-kpi="quiet-cycles"[\s\S]*?<p class="kpi-value">1<\/p>/);

  assert.match(html, /What went wrong/);
  assert.match(html, /1 cycle\(s\): fix blocked by the quality gate — gate is red/);
  assert.match(html, /1 cycle\(s\): workflow failed — model timeout/);
  assert.match(html, /Timeline \(UTC\)/);
  assert.match(html, /<td class="time">22:00<\/td>/);
  assert.match(html, /merged fix after gate passed/);
  assert.match(html, /Needs you/);
  assert.match(html, /1 fix\(es\) blocked by the SonarQube quality gate — gate is red/);
  assert.match(html, /Report generated at <span class="generated-at">2026-12-18T04:00:05\.000Z<\/span>/);
});

test("buildMorningReportHtml escapes dangerous characters and shows the dry-run badge", () => {
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "cycle-001", mode: "keyless-scripted", model: "nightshift-scripted" },
    { ts: "2026-12-17T22:00:02.000Z", event: "triage.recorded", cycleId: "cycle-001", flaky: ["<script>alert(1)</script>", "quote\"name"] },
    { ts: "2026-12-17T22:00:03.000Z", event: "cycle.failed", cycleId: "cycle-001", error: "boom <img src=x onerror=alert('x')> & more" }
  ];
  const html = buildMorningReportHtml(events, {
    shiftState: { shiftId: "shift-<b>dry</b>", startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-17T23:00:00.000Z" },
    generatedAt: "2026-12-17T23:00:01.000Z"
  });

  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.equal(html.includes("<img src=x"), false);
  assert.equal(/<script\b/i.test(html), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(&#39;x&#39;\)&gt; &amp; more/);
  assert.match(html, /shift-&lt;b&gt;dry&lt;\/b&gt;/);
  assert.match(html, /quote&quot;name/);
  assert.match(html, /keyless scripted dry run/);
  assert.match(html, /class="badge badge-dry"/);
  assert.match(html, /class="badge badge-warning">⚠ Dry run/);
});

const overviewMeasures = [
  { metric: "alert_status", value: "OK" },
  { metric: "bugs", value: "3" },
  { metric: "vulnerabilities", value: "0" },
  { metric: "code_smells", value: "12" },
  { metric: "coverage", value: "87.5" },
  { metric: "duplicated_lines_density", value: "1.2" },
  { metric: "ncloc", value: "4200" },
  { metric: "sqale_rating", value: "1.0" },
  { metric: "reliability_rating", value: "1.0" },
  { metric: "security_rating", value: "1.0" }
];

const sonarAvailable = {
  available: true,
  qualityGate: "OK",
  bugs: 3,
  vulnerabilities: 0,
  codeSmells: 12,
  coverage: 87.5,
  duplicatedLinesDensity: 1.2,
  linesOfCode: 4200,
  maintainabilityRating: "1.0",
  reliabilityRating: "1.0",
  securityRating: "1.0",
  checkedAt: "2026-12-18T04:00:00.000Z",
  projectKey: "project_key"
};

test("buildMorningReportData exposes the sonar overview", () => {
  const absent = buildMorningReportData([], { generatedAt: "2026-12-18T04:00:05.000Z" });
  assert.equal(absent.sonar, null);
  const present = buildMorningReportData([], { generatedAt: "2026-12-18T04:00:05.000Z", sonar: sonarAvailable });
  assert.deepEqual(present.sonar, sonarAvailable);
});

test("buildMorningReport includes the SonarQube Cloud snapshot between summary and problems", () => {
  const events = [{ ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" }];
  const report = buildMorningReport(events, { generatedAt: "2026-12-18T04:00:05.000Z", sonar: sonarAvailable });

  assert.match(report, /## SonarQube Cloud snapshot/);
  assert.match(report, /- \*\*Quality gate:\*\* OK/);
  assert.match(report, /- \*\*Bugs:\*\* 3/);
  assert.match(report, /- \*\*Vulnerabilities:\*\* 0/);
  assert.match(report, /- \*\*Code smells:\*\* 12/);
  assert.match(report, /- \*\*Coverage:\*\* 87\.5%/);
  assert.match(report, /- \*\*Duplicated lines:\*\* 1\.2%/);
  assert.match(report, /- \*\*Lines of code:\*\* 4200/);
  assert.match(report, /- \*\*Maintainability rating:\*\* 1\.0/);
  assert.match(report, /- \*\*Reliability rating:\*\* 1\.0/);
  assert.match(report, /- \*\*Security rating:\*\* 1\.0/);

  const summaryIndex = report.indexOf("Quiet cycles (no flaky tests)");
  const sonarIndex = report.indexOf("## SonarQube Cloud snapshot");
  const problemsIndex = report.indexOf("## What went wrong");
  assert.ok(summaryIndex < sonarIndex && sonarIndex < problemsIndex);

  const omitted = buildMorningReport(events, { generatedAt: "2026-12-18T04:00:05.000Z" });
  assert.equal(omitted.includes("SonarQube Cloud snapshot"), false);
  const unavailable = buildMorningReport(events, { generatedAt: "2026-12-18T04:00:05.000Z", sonar: { available: false, reason: "no token" } });
  assert.equal(unavailable.includes("SonarQube Cloud snapshot"), false);
});

test("buildMorningReportHtml renders the SonarQube Cloud snapshot escaped between KPIs and problems", () => {
  const events = [{ ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" }];
  const hostile = { ...sonarAvailable, qualityGate: "<script>alert(1)</script>", projectKey: "<b>k</b>" };
  const html = buildMorningReportHtml(events, { generatedAt: "2026-12-18T04:00:05.000Z", sonar: hostile });

  assert.match(html, /<h2 id="sonar-title">SonarQube Cloud snapshot<\/h2>/);
  assert.match(html, /Quality gate:<\/strong> &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Bugs:<\/strong> 3/);
  assert.match(html, /Coverage:<\/strong> 87\.5%/);
  assert.equal(html.includes("<script>alert(1)</script>"), false);

  const kpiIndex = html.indexOf("aria-labelledby=\"kpis-title\"");
  const sonarIndex = html.indexOf("aria-labelledby=\"sonar-title\"");
  const problemsIndex = html.indexOf("aria-labelledby=\"problems-title\"");
  assert.ok(kpiIndex < sonarIndex && sonarIndex < problemsIndex);

  const omitted = buildMorningReportHtml(events, { generatedAt: "2026-12-18T04:00:05.000Z" });
  assert.equal(omitted.includes("SonarQube Cloud snapshot"), false);
  const unavailable = buildMorningReportHtml(events, { generatedAt: "2026-12-18T04:00:05.000Z", sonar: { available: false, reason: "no token" } });
  assert.equal(unavailable.includes("SonarQube Cloud snapshot"), false);
});

test("generateMorningReport fetches the sonar overview when a token is configured", async () => {
  const dir = tempDir("ns-report-sonar-");
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" },
    { ts: "2026-12-17T22:00:01.000Z", event: "shift.completed" }
  ];
  writeFileSync(join(dir, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

  let requestedUrl;
  const result = await generateMorningReport({
    logDir: dir,
    cfg: {
      sonarHostUrl: "https://sonar.example.com",
      sonarProjectKey: "project_key",
      sonarToken: "secret"
    },
    fetchImpl: async (url) => {
      requestedUrl = url;
      return { ok: true, json: async () => ({ component: { key: "project_key", measures: overviewMeasures } }) };
    },
    generatedAt: "2026-12-18T04:00:05.000Z"
  });

  assert.equal(requestedUrl.pathname, "/api/measures/component");
  assert.equal(requestedUrl.searchParams.get("component"), "project_key");
  assert.match(result.markdown, /## SonarQube Cloud snapshot/);
  assert.match(result.markdown, /- \*\*Bugs:\*\* 3/);
  assert.match(result.html, /SonarQube Cloud snapshot/);
  assert.match(readFileSync(result.reportPath, "utf8"), /## SonarQube Cloud snapshot/);
  assert.match(readFileSync(result.htmlPath, "utf8"), /SonarQube Cloud snapshot/);
});

test("generateMorningReport skips the sonar overview without a token", async () => {
  const dir = tempDir("ns-report-nosonar-");
  const events = [{ ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" }];
  writeFileSync(join(dir, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

  let called = false;
  const result = await generateMorningReport({
    logDir: dir,
    cfg: { sonarHostUrl: "https://sonar.example.com", sonarProjectKey: "project_key" },
    fetchImpl: async () => { called = true; return { ok: true, json: async () => ({}) }; },
    generatedAt: "2026-12-18T04:00:05.000Z"
  });

  assert.equal(called, false);
  assert.equal(result.markdown.includes("SonarQube Cloud snapshot"), false);
  assert.equal(result.html.includes("SonarQube Cloud snapshot"), false);
});

test("generateMorningReport still writes both reports when the sonar overview fails", async () => {
  const dir = tempDir("ns-report-sonarfail-");
  const events = [{ ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "keyless-scripted" }];
  writeFileSync(join(dir, "events.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

  const result = await generateMorningReport({
    logDir: dir,
    cfg: {
      sonarHostUrl: "https://sonar.example.com",
      sonarProjectKey: "project_key",
      sonarToken: "secret"
    },
    fetchImpl: async () => ({ ok: false, status: 503 }),
    generatedAt: "2026-12-18T04:00:05.000Z"
  });

  assert.equal(existsSync(result.reportPath), true);
  assert.equal(existsSync(result.htmlPath), true);
  assert.equal(result.markdown.includes("SonarQube Cloud snapshot"), false);
  assert.equal(result.html.includes("SonarQube Cloud snapshot"), false);
  assert.match(readFileSync(result.reportPath, "utf8"), /Good morning/);
  assert.match(readFileSync(result.htmlPath, "utf8"), /Night Shift — Morning Report/);
});

test("morning report surfaces opened pull requests and treats pr_failed as a problem", () => {
  const prUrl = "https://github.com/example/repo/pull/42?a=1&b=2";
  const events = [
    { ts: "2026-12-17T22:00:00.000Z", event: "shift.started", mode: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:01.000Z", event: "cycle.started", cycleId: "cycle-001", mode: "live", model: "google:gemini-3.5-flash" },
    { ts: "2026-12-17T22:00:02.000Z", event: "triage.recorded", cycleId: "cycle-001", flaky: ["a flaky"] },
    { ts: "2026-12-17T22:00:03.000Z", event: "tirion.fix.finished", cycleId: "cycle-001", ok: true, exitCode: 0 },
    { ts: "2026-12-17T22:00:04.000Z", event: "verify.finished", cycleId: "cycle-001", ok: true, failures: [], roundsRun: 3 },
    { ts: "2026-12-17T22:00:05.000Z", event: "sonar.gate.finished", cycleId: "cycle-001", status: "OK" },
    { ts: "2026-12-17T22:00:06.000Z", event: "cycle.finalized", cycleId: "cycle-001", status: "pr_opened", prUrl, branch: "nightshift/cycle-001", commit: "abcdef1234567890" },
    { ts: "2026-12-17T22:15:00.000Z", event: "cycle.finalized", cycleId: "cycle-002", status: "pr_failed", reason: "gh pr create failed: not logged in" }
  ];
  const shiftState = { shiftId: "shift-pr", startedAt: "2026-12-17T22:00:00.000Z", completedAt: "2026-12-18T04:00:00.000Z" };
  const generatedAt = "2026-12-18T04:00:05.000Z";
  const data = buildMorningReportData(events, { shiftState, generatedAt });

  assert.equal(data.summary.prOpened.length, 1);
  assert.equal(data.summary.merged.length, 0);
  assert.equal(data.summary.otherProblems.length, 1);
  assert.equal(data.summary.otherProblems[0].status, "pr_failed");
  assert.equal(data.problems.some((problem) => problem.includes("pr_opened")), false);
  assert.ok(data.problems.some((problem) => problem.includes("pr_failed: gh pr create failed: not logged in")));
  assert.ok(data.needsYou.includes(`Review and merge pull request: ${prUrl} (cycle-001)`));
  assert.ok(data.timeline.some((entry) => entry.text === `opened a pull request after gate passed: ${prUrl}`));

  const report = buildMorningReport(events, { shiftState, generatedAt });
  assert.match(report, /Merged after passing the gate:\*\* 0/);
  assert.match(report, /Pull requests opened for review:\*\* 1/);
  assert.match(report, /- \[ \] Review and merge pull request: https:\/\/github\.com\/example\/repo\/pull\/42\?a=1&b=2 \(cycle-001\)/);
  assert.match(report, /1 cycle\(s\): pr_failed: gh pr create failed: not logged in/);
  assert.match(report, /opened a pull request after gate passed: https:\/\/github\.com\/example\/repo\/pull\/42\?a=1&b=2/);
  assert.equal(report.includes("pr_opened:"), false);
  assert.equal(report.includes("merged fix after gate passed"), false);

  const html = buildMorningReportHtml(events, { shiftState, generatedAt });
  assert.match(html, /data-kpi="pull-requests-opened"[\s\S]*?<p class="kpi-value">1<\/p>/);
  assert.match(html, /opened a pull request after gate passed: https:\/\/github\.com\/example\/repo\/pull\/42\?a=1&amp;b=2/);
  assert.match(html, /Review and merge pull request: https:\/\/github\.com\/example\/repo\/pull\/42\?a=1&amp;b=2 \(cycle-001\)/);
  assert.match(html, /<li><input type="checkbox" disabled aria-label="To do"> <span>Review and merge pull request:/);
  assert.match(html, /pr_failed: gh pr create failed: not logged in/);
});
