import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkQualityGate } from "./sonar.js";
import { readJsonIfExists, readJsonLines } from "./storage.js";

const REQUIRED_PACKAGES = ["omega-core", "omega-sdk", "omega-memory"];
const MIN_NODE = [22, 18, 0];
const SIX_HOURS_MS = 6 * 3_600_000;

const VENDOR_KEY_VARS = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  groq: ["GROQ_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  vertex: ["OMEGA_VERTEX_CREDS", "OMEGA_VERTEX_SA", "GOOGLE_APPLICATION_CREDENTIALS"]
};

function check(id, label, status, detail, next) {
  return next === undefined ? { id, label, status, detail } : { id, label, status, detail, next };
}

function defaultExec(bin, args) {
  const result = spawnSync(bin, args, { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error ?? null };
}

function compareVersions(actual, minimum) {
  const parts = String(actual).replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < 3; index += 1) {
    const left = parts[index] ?? 0;
    const right = minimum[index] ?? 0;
    if (left !== right) return left > right ? 1 : -1;
  }
  return 0;
}

export function checkNodeVersion(version) {
  const clean = String(version).replace(/^v/, "");
  return compareVersions(clean, MIN_NODE) >= 0
    ? check("node", "Node.js version", "pass", `v${clean} (needs >= 22.18)`)
    : check("node", "Node.js version", "fail", `v${clean} is older than 22.18`, "Install Node.js 22.18 or later (see .nvmrc).");
}

export function checkOmegaPackages(cfg) {
  const missing = REQUIRED_PACKAGES.filter(
    (name) => !existsSync(join(cfg.projectRoot, "node_modules", "@future-agi", name, "package.json"))
  );
  if (missing.length === 0) {
    return check("packages", "Omega packages", "pass", "@future-agi/omega-core, omega-sdk, omega-memory installed");
  }
  const missingList = missing.map((name) => `@future-agi/${name}`).join(", ");
  return check("packages", "Omega packages", "fail", `missing: ${missingList}`, "Run `npm install` in the project folder.");
}

export function checkLiveModel({ cfg, env }) {
  const id = "live_model";
  const label = "Omega live model";
  if (cfg.keyless || env.NIGHTSHIFT_KEYLESS === "1") {
    return check(id, label, "warn", "keyless scripted mode is forced (NIGHTSHIFT_KEYLESS=1); agents will not call a real model", "Unset NIGHTSHIFT_KEYLESS and set OMEGA_LIVE_MODEL plus its provider key for a real shift.");
  }
  const spec = env.OMEGA_LIVE_MODEL?.trim();
  if (!spec) {
    return check(id, label, "fail", "OMEGA_LIVE_MODEL is not set; agents would run keyless", "Set OMEGA_LIVE_MODEL and its provider API key in .env (see .env.example).");
  }
  const colon = spec.indexOf(":");
  const vendor = colon > 0 ? spec.slice(0, colon).toLowerCase() : "";
  const model = colon > 0 ? spec.slice(colon + 1).trim() : "";
  if (vendor.length === 0 || model.length === 0) {
    return check(id, label, "fail", `OMEGA_LIVE_MODEL must be <vendor>:<model> (got "${spec}")`, "Example: google:gemini-3.5-flash or openai-compatible:deepseek/deepseek-v4.1-flash.");
  }
  if (vendor === "openai-compatible") {
    const baseUrl = env.OMEGA_LIVE_BASE_URL?.trim();
    if (!baseUrl) {
      return check(id, label, "fail", "openai-compatible needs OMEGA_LIVE_BASE_URL", "Set OMEGA_LIVE_BASE_URL (and OMEGA_LIVE_API_KEY if the server requires one).");
    }
    return check(id, label, "pass", `${spec} via ${baseUrl}${env.OMEGA_LIVE_API_KEY?.trim() ? "" : " (no API key set - fine for a local server)"}`);
  }
  if (vendor === "vertex") {
    return VENDOR_KEY_VARS.vertex.some((name) => env[name]?.trim())
      ? check(id, label, "pass", `${spec} (Vertex credentials present)`)
      : check(id, label, "fail", "Vertex needs a service-account key file variable", `Set one of ${VENDOR_KEY_VARS.vertex.join(", ")}.`);
  }
  const variables = VENDOR_KEY_VARS[vendor];
  if (!variables) {
    return check(id, label, "warn", `vendor "${vendor}" is not in the preflight key map`, "Verify credentials with `omega auth status` and your provider's key variable.");
  }
  return variables.some((name) => env[name]?.trim())
    ? check(id, label, "pass", `${spec} (${variables[0]} is set)`)
    : check(id, label, "fail", `${vendor} needs ${variables.join(" or ")} to be set`, `Add ${variables[0]} to .env.`);
}

export function checkTirion({ cfg, exec }) {
  const id = "tirion";
  const label = "Tirion coding agent";
  const version = exec(cfg.tirionBin, ["--version"]);
  if (version.error || version.status !== 0) {
    return check(id, label, "fail", `binary "${cfg.tirionBin}" is not runnable`, "Install Tirion or set TIRION_BIN in .env.");
  }
  const versionLine = (version.stdout ?? "").trim().split("\n")[0] || "tirion";
  const auth = exec(cfg.tirionBin, ["auth", "status"]);
  if (auth.error || auth.status !== 0) {
    return check(id, label, "fail", `${versionLine}; "tirion auth status" failed`, "Run `tirion auth login` (API key, ChatGPT or GitHub Copilot) or `tirion auth set <provider>`.");
  }
  const providers = [...new Set(
    String(auth.stdout ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /✓| ok /.test(line))
      .map((line) => line.split(/\s+/)[0])
      .filter((name) => name.length > 0 && name !== "provider")
  )];
  if (providers.length === 0) {
    return check(id, label, "fail", `${versionLine}; no provider is authenticated`, "Run `tirion auth login` (API key, ChatGPT or GitHub Copilot) or `tirion auth set <provider>`.");
  }
  return check(id, label, "pass", `${versionLine}; authenticated provider(s): ${providers.join(", ")}`);
}

export async function checkSonarGate({ cfg, fetchImpl = fetch }) {
  const id = "sonar_gate";
  const label = "SonarQube quality gate";
  if (!cfg.sonarToken) {
    return check(id, label, "fail", "SONAR_TOKEN is not set; the merge guard fails closed and no fix can merge", "Import the repo into SonarQube Cloud, create a token, and set SONAR_TOKEN in .env and as the GitHub secret.");
  }
  if (!cfg.sonarProjectKey) {
    return check(id, label, "fail", "SONAR_PROJECT_KEY is not set", "Set SONAR_PROJECT_KEY in .env and sonar-project.properties.");
  }
  const gate = await checkQualityGate({
    hostUrl: cfg.sonarHostUrl,
    projectKey: cfg.sonarProjectKey,
    token: cfg.sonarToken,
    branch: cfg.sonarBranch,
    fetchImpl: cfg.sonarFetch ?? fetchImpl
  });
  if (gate.status === "OK") {
    return check(id, label, "pass", `quality gate OK for ${cfg.sonarProjectKey} on ${cfg.sonarHostUrl}`);
  }
  if (gate.status === "blocked") {
    return check(id, label, "fail", gate.reason ?? "SonarQube request was blocked", "Check SONAR_TOKEN, SONAR_PROJECT_KEY, SONAR_HOST_URL and network access.");
  }
  return check(id, label, "fail", `quality gate status is ${gate.status} for ${cfg.sonarProjectKey}`, "Resolve the failing gate condition(s) on main, then re-run preflight.");
}

export function checkTargetRepo(cfg) {
  return existsSync(join(cfg.targetDir, ".git"))
    ? check("target_repo", "Target repository", "pass", cfg.targetDir)
    : check("target_repo", "Target repository", "warn", `${cfg.targetDir} is not initialized yet - the first cycle copies fixtures/demo-repo into it`, "Optional: set NIGHTSHIFT_TARGET_DIR to a dedicated clone of a real repo.");
}

function sanitizeRemote(url) {
  return String(url).replace(/\/\/[^@/]+@/, "//");
}

export function checkRepoRemote({ cfg, exec }) {
  const id = "repo_publish";
  const label = "Public GitHub repo";
  const remote = exec("git", ["-C", cfg.projectRoot, "remote", "get-url", "origin"]);
  const firstLine = String(remote.stdout ?? "").trim().split("\n")[0] ?? "";
  if (remote.error || remote.status !== 0 || firstLine.length === 0) {
    return check(id, label, "fail", "no git `origin` remote is configured", "Create a public GitHub repo and push `main` (e.g. `gh repo create <name> --public --source=. --remote=origin --push`).");
  }
  return check(id, label, "pass", `origin: ${sanitizeRemote(firstLine)}`);
}

function formatHours(ms) {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.round((ms % 3_600_000) / 60_000);
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

function listShiftDirs(runsDir) {
  if (!existsSync(runsDir)) return [];
  const dirs = new Set();
  for (const relative of readdirSync(runsDir, { recursive: true })) {
    if (typeof relative === "string" && relative.endsWith("shift.json")) {
      dirs.add(join(runsDir, dirname(relative)));
    }
  }
  return [...dirs];
}

function isLiveShift(shiftDir) {
  const events = readJsonLines(join(shiftDir, "events.jsonl"));
  const started = events.find((event) => event.event === "shift.started");
  if (started) return typeof started.mode === "string" && started.mode.length > 0 && started.mode !== "keyless-scripted";
  return events.some((event) => event.event === "cycle.started" && event.mode === "live");
}

/** Find a completed, live-model shift folder whose start-to-completion span is at least 6 hours. */
export function findLiveSixHourShift(runsDir) {
  for (const shiftDir of listShiftDirs(runsDir)) {
    const state = readJsonIfExists(join(shiftDir, "shift.json"));
    if (!state || state.status !== "completed") continue;
    const durationMs = Date.parse(state.completedAt) - Date.parse(state.startedAt);
    if (!Number.isFinite(durationMs) || durationMs < SIX_HOURS_MS) continue;
    if (!isLiveShift(shiftDir)) continue;
    return { shiftDir, state, durationMs };
  }
  return undefined;
}

export function checkSixHourRun(cfg) {
  const id = "six_hour_run";
  const label = "6-hour unattended run log";
  const found = findLiveSixHourShift(cfg.runsDir);
  if (found) {
    return check(id, label, "pass", `${found.shiftDir} (${formatHours(found.durationMs)}, live model)`);
  }
  const shiftDirs = listShiftDirs(cfg.runsDir);
  const suffix = shiftDirs.length > 0
    ? ` (${shiftDirs.length} shift folder(s) exist, none is a completed live shift of 6h+)`
    : "";
  return check(
    id,
    label,
    "fail",
    `no completed live shift of at least 6 hours found under runs/${suffix}`,
    "Run an overnight shift with a live model and green gate: `npm run nightshift:6h`, then commit runs/<date>/shift-*/."
  );
}

export async function runPreflight({ cfg, env = process.env, exec = defaultExec, fetchImpl = fetch, nodeVersion = process.versions.node, generatedAt = new Date().toISOString() }) {
  const checks = [
    checkNodeVersion(nodeVersion),
    checkOmegaPackages(cfg),
    checkLiveModel({ cfg, env }),
    checkTirion({ cfg, exec }),
    await checkSonarGate({ cfg, fetchImpl }),
    checkTargetRepo(cfg),
    checkRepoRemote({ cfg, exec }),
    checkSixHourRun(cfg)
  ];
  const summary = {
    pass: checks.filter((item) => item.status === "pass").length,
    warn: checks.filter((item) => item.status === "warn").length,
    fail: checks.filter((item) => item.status === "fail").length
  };
  return { ok: summary.fail === 0, checks, summary, generatedAt };
}

const ICONS = { pass: "✅", warn: "⚠️", fail: "❌" };

export function formatPreflight(result) {
  const lines = [
    `Night Shift preflight — ${result.ok ? "READY" : "NOT READY"} (${result.summary.pass} pass, ${result.summary.warn} warn, ${result.summary.fail} fail)`
  ];
  for (const item of result.checks) {
    lines.push(`${ICONS[item.status]} ${item.label}: ${item.detail}`);
    if (item.next && item.status !== "pass") lines.push(`   → ${item.next}`);
  }
  lines.push(result.ok
    ? "All required checks passed - you are ready for the 6-hour shift and submission."
    : "Fix the ❌ items above, then run `npm run preflight` again.");
  return lines.join("\n");
}
