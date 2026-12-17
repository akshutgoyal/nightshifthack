import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const PROBE_TIMEZONES = ["UTC", "Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"];
const VERIFY_TIMEZONES = ["UTC", "Pacific/Kiritimati", "America/New_York", "Asia/Kolkata"];

function toBoundedInt(value, fallback, { min, max }) {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function toBoundedNumber(value, fallback, { min, max }) {
  const parsed = Number.parseFloat(value ?? "");
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function nonEmpty(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > 0 ? text : undefined;
}

function resolveFromRoot(value, fallback) {
  return resolve(PROJECT_ROOT, nonEmpty(value) ?? fallback);
}

export function buildProbeSchedule(rounds) {
  return {
    seeds: Array.from({ length: rounds }, (_, index) => 17 + index * 24),
    timezones: Array.from({ length: rounds }, (_, index) => PROBE_TIMEZONES[index % PROBE_TIMEZONES.length])
  };
}

export function buildVerifySchedule(rounds) {
  return {
    seeds: Array.from({ length: rounds }, (_, index) => 106 + index * 25),
    timezones: Array.from({ length: rounds }, (_, index) => VERIFY_TIMEZONES[index % VERIFY_TIMEZONES.length])
  };
}

export function loadConfig(env = process.env, overrides = {}) {
  const probeRounds = toBoundedInt(env.NIGHTSHIFT_PROBE_ROUNDS, 3, { min: 2, max: 8 });
  const verifyRounds = toBoundedInt(env.NIGHTSHIFT_VERIFY_ROUNDS, 3, { min: 2, max: 8 });
  const probeSchedule = buildProbeSchedule(probeRounds);
  const verifySchedule = buildVerifySchedule(verifyRounds);

  return {
    projectRoot: PROJECT_ROOT,
    runsDir: resolveFromRoot(env.NIGHTSHIFT_RUNS_DIR, "runs"),
    targetDir: resolveFromRoot(env.NIGHTSHIFT_TARGET_DIR, ".nightshift/target"),
    fixtureDir: resolve(PROJECT_ROOT, "fixtures/demo-repo"),
    probeRounds,
    probeSeeds: probeSchedule.seeds,
    probeTimezones: probeSchedule.timezones,
    verifyRounds,
    verifySeeds: verifySchedule.seeds,
    verifyTimezones: verifySchedule.timezones,
    tirionBin: nonEmpty(env.TIRION_BIN) ?? "tirion",
    tirionTimeoutSeconds: toBoundedInt(env.TIRION_TIMEOUT_SECONDS, 900, { min: 10, max: 7200 }),
    maxFixAttempts: toBoundedInt(env.NIGHTSHIFT_MAX_FIX_ATTEMPTS, 2, { min: 1, max: 5 }),
    sonarHostUrl: nonEmpty(env.SONAR_HOST_URL) ?? "https://sonarcloud.io",
    sonarProjectKey: nonEmpty(env.SONAR_PROJECT_KEY) ?? "akshutgoyal_nightshifthack",
    sonarToken: nonEmpty(env.SONAR_TOKEN) ?? "",
    morningReportWebhookUrl: nonEmpty(env.MORNING_REPORT_WEBHOOK_URL) ?? "",
    defaultHours: toBoundedNumber(env.NIGHTSHIFT_HOURS, 6, { min: 0.01, max: 72 }),
    defaultIntervalMinutes: toBoundedNumber(env.NIGHTSHIFT_INTERVAL_MINUTES, 15, { min: 1, max: 720 }),
    openPullRequest: env.NIGHTSHIFT_OPEN_PR === "1",
    ghBin: nonEmpty(env.GH_BIN) ?? "gh",
    keyless: env.NIGHTSHIFT_KEYLESS === "1",
    ...overrides
  };
}

/** Apply CLI-style overrides, rebuilding probe schedules when the round count changes. */
export function overrideConfig(config, { probeRounds, targetDir, runsDir, tirionBin, sonarToken } = {}) {
  const next = { ...config };
  if (probeRounds !== undefined) {
    const rounds = toBoundedInt(probeRounds, config.probeRounds, { min: 2, max: 8 });
    const schedule = buildProbeSchedule(rounds);
    next.probeRounds = rounds;
    next.probeSeeds = schedule.seeds;
    next.probeTimezones = schedule.timezones;
  }
  if (targetDir !== undefined) next.targetDir = resolve(PROJECT_ROOT, targetDir);
  if (runsDir !== undefined) next.runsDir = resolve(PROJECT_ROOT, runsDir);
  if (tirionBin !== undefined) next.tirionBin = tirionBin;
  if (sonarToken !== undefined) next.sonarToken = sonarToken;
  return next;
}
