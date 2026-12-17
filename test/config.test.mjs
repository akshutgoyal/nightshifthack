import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProbeSchedule, buildVerifySchedule, loadConfig, overrideConfig, PROJECT_ROOT } from "../src/config.js";

test("loadConfig returns documented defaults", () => {
  const config = loadConfig({});
  assert.equal(config.projectRoot, PROJECT_ROOT);
  assert.equal(config.runsDir, `${PROJECT_ROOT}/runs`);
  assert.equal(config.targetDir, `${PROJECT_ROOT}/.nightshift/target`);
  assert.equal(config.fixtureDir, `${PROJECT_ROOT}/fixtures/demo-repo`);
  assert.equal(config.probeRounds, 3);
  assert.equal(config.verifyRounds, 3);
  assert.equal(config.probeSeeds.length, 3);
  assert.equal(config.probeTimezones.length, 3);
  assert.equal(config.probeTimezones[0], "UTC");
  assert.equal(config.probeTimezones[1], "Pacific/Kiritimati");
  assert.equal(config.verifySeeds.length, 3);
  assert.equal(config.verifyTimezones.length, 3);
  assert.equal(config.tirionBin, "tirion");
  assert.equal(config.tirionTimeoutSeconds, 900);
  assert.equal(config.maxFixAttempts, 2);
  assert.equal(config.sonarHostUrl, "https://sonarcloud.io");
  assert.equal(config.sonarProjectKey, "akshutgoyal_nightshifthack");
  assert.equal(config.sonarToken, "");
  assert.equal(config.morningReportWebhookUrl, "");
  assert.equal(config.defaultHours, 6);
  assert.equal(config.defaultIntervalMinutes, 15);
  assert.equal(config.openPullRequest, false);
  assert.equal(config.ghBin, "gh");
  assert.equal(config.keyless, false);
});

test("loadConfig reads environment overrides and clamps bounds", () => {
  const config = loadConfig({
    NIGHTSHIFT_PROBE_ROUNDS: "5",
    NIGHTSHIFT_VERIFY_ROUNDS: "2",
    NIGHTSHIFT_TARGET_DIR: "custom/target",
    NIGHTSHIFT_RUNS_DIR: "/tmp/custom-runs",
    TIRION_BIN: "/opt/tirion",
    TIRION_TIMEOUT_SECONDS: "99999",
    NIGHTSHIFT_MAX_FIX_ATTEMPTS: "0",
    SONAR_HOST_URL: "https://sonar.example.com",
    SONAR_PROJECT_KEY: "my_project",
    SONAR_TOKEN: "  secret-token  ",
    MORNING_REPORT_WEBHOOK_URL: "https://hooks.example.com/abc",
    NIGHTSHIFT_HOURS: "12.5",
    NIGHTSHIFT_INTERVAL_MINUTES: "30",
    NIGHTSHIFT_OPEN_PR: "1",
    GH_BIN: "/opt/gh",
    NIGHTSHIFT_KEYLESS: "1"
  });
  assert.equal(config.probeRounds, 5);
  assert.equal(config.probeSeeds.length, 5);
  assert.equal(config.probeTimezones.length, 5);
  assert.equal(config.probeTimezones[4], "UTC");
  assert.equal(config.verifyRounds, 2);
  assert.equal(config.targetDir, `${PROJECT_ROOT}/custom/target`);
  assert.equal(config.runsDir, "/tmp/custom-runs");
  assert.equal(config.tirionBin, "/opt/tirion");
  assert.equal(config.tirionTimeoutSeconds, 7200);
  assert.equal(config.maxFixAttempts, 1);
  assert.equal(config.sonarHostUrl, "https://sonar.example.com");
  assert.equal(config.sonarProjectKey, "my_project");
  assert.equal(config.sonarToken, "secret-token");
  assert.equal(config.morningReportWebhookUrl, "https://hooks.example.com/abc");
  assert.equal(config.defaultHours, 12.5);
  assert.equal(config.defaultIntervalMinutes, 30);
  assert.equal(config.openPullRequest, true);
  assert.equal(config.ghBin, "/opt/gh");
  assert.equal(config.keyless, true);

  const clamped = loadConfig({ NIGHTSHIFT_PROBE_ROUNDS: "1", NIGHTSHIFT_VERIFY_ROUNDS: "99", NIGHTSHIFT_HOURS: "nope", NIGHTSHIFT_INTERVAL_MINUTES: "0" });
  assert.equal(clamped.probeRounds, 2);
  assert.equal(clamped.verifyRounds, 8);
  assert.equal(clamped.defaultHours, 6);
  assert.equal(clamped.defaultIntervalMinutes, 1);
});

test("schedules are deterministic and repeat timezones", () => {
  assert.deepEqual(buildProbeSchedule(4).seeds, [17, 41, 65, 89]);
  assert.deepEqual(buildProbeSchedule(5).timezones, ["UTC", "Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata", "UTC"]);
  assert.deepEqual(buildVerifySchedule(2).seeds, [106, 131]);
});

test("overrideConfig rebuilds probe schedule and resolves paths", () => {
  const base = loadConfig({});
  const next = overrideConfig(base, { probeRounds: "4", targetDir: "/abs/target", runsDir: "rel-runs", tirionBin: "custom-t", sonarToken: "tok" });
  assert.equal(next.probeRounds, 4);
  assert.equal(next.probeSeeds.length, 4);
  assert.equal(next.targetDir, "/abs/target");
  assert.equal(next.runsDir, `${PROJECT_ROOT}/rel-runs`);
  assert.equal(next.tirionBin, "custom-t");
  assert.equal(next.sonarToken, "tok");
  assert.equal(base.probeRounds, 3);
});
