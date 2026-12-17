import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const GIT_BIN = process.env.GIT_BIN?.trim() || (existsSync("/usr/bin/git") ? "/usr/bin/git" : "git");

export function runGit(cwd, args, { allowFailure = false } = {}) {
  const result = spawnSync(GIT_BIN, args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  const ok = result.status === 0;
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  if (!ok && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed (exit ${result.status}): ${stderr || stdout}`);
  }
  return { ok, status: result.status ?? 1, stdout, stderr };
}

export function sanitizeBranchPart(value) {
  let cleaned = String(value).replaceAll(/[^a-zA-Z0-9._-]+/g, "-");
  while (cleaned.startsWith("-")) cleaned = cleaned.slice(1);
  while (cleaned.endsWith("-")) cleaned = cleaned.slice(0, -1);
  return cleaned.length > 0 ? cleaned : "cycle";
}

export function fixBranchName(cycleId) {
  return `nightshift/${sanitizeBranchPart(cycleId)}`;
}

function listFixBranches(targetDir) {
  const result = runGit(targetDir, ["for-each-ref", "--format=%(refname:short)", "refs/heads/nightshift/"]);
  return result.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

/** Create `.nightshift/target` from the fixture repo (as its own git repo) if it does not exist yet. */
export function ensureTargetRepo(cfg, logger) {
  const target = cfg.targetDir;
  if (existsSync(join(target, ".git"))) return target;

  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  cpSync(cfg.fixtureDir, target, { recursive: true });
  runGit(target, ["init", "-b", "main"]);
  runGit(target, ["config", "user.name", "Night Shift Bot"]);
  runGit(target, ["config", "user.email", "nightshift@localhost"]);
  runGit(target, ["add", "-A"]);
  runGit(target, ["commit", "-m", "chore: baseline demo service"]);
  logger?.log("TARGET", `initialized target repository at ${target} from fixtures/demo-repo`);
  logger?.event("target.initialized", { targetDir: target });
  return target;
}

/** Put the target repo on a clean main branch before starting a fresh cycle. */
export function resetTargetForFreshCycle(cfg, logger) {
  ensureTargetRepo(cfg, logger);
  const target = cfg.targetDir;
  runGit(target, ["checkout", "-f", "main"]);
  runGit(target, ["clean", "-fd"]);
  for (const branch of listFixBranches(target)) {
    runGit(target, ["branch", "-D", branch], { allowFailure: true });
  }
  logger?.log("TARGET", "target repository reset to clean main");
  logger?.event("target.reset", { targetDir: target });
}

/** Create (or reset) the fix branch from main. Safe to call again after a crash mid-fixer step. */
export function prepareFixBranch(cfg, branch, logger) {
  const target = cfg.targetDir;
  runGit(target, ["checkout", "-f", "main"]);
  runGit(target, ["clean", "-fd"]);
  runGit(target, ["checkout", "-B", branch, "main"]);
  logger?.log("GIT", `fix branch ${branch} created from main`);
  logger?.event("git.branch.created", { branch });
}

/** Discard the branch and any uncommitted edits, returning the target repo to clean main. */
export function cleanupFixBranch(cfg, branch, logger) {
  const target = cfg.targetDir;
  try {
    runGit(target, ["merge", "--abort"], { allowFailure: true });
    runGit(target, ["checkout", "-f", "main"], { allowFailure: true });
    runGit(target, ["clean", "-fd"], { allowFailure: true });
    runGit(target, ["branch", "-D", branch], { allowFailure: true });
    logger?.log("GIT", `discarded fix branch ${branch}; main is unchanged`);
    logger?.event("git.branch.discarded", { branch });
  } catch (error) {
    logger?.log("GIT", `cleanup warning: ${error.message}`);
  }
}

/** Commit the verified change on the fix branch and merge it into main. Only called after the gate passes. */
export function mergeVerifiedFix({ cfg, branch, runDir, commitMessage, logger }) {
  const target = cfg.targetDir;
  try {
    runGit(target, ["add", "-A"]);
    const status = runGit(target, ["status", "--porcelain"]).stdout;
    if (status.length === 0) {
      return { merged: false, reason: "Tirion made no changes to the repository" };
    }
    const patch = runGit(target, ["diff", "--cached"]).stdout;
    writeFileSync(join(runDir, "fix.patch"), `${patch}\n`);
    runGit(target, ["commit", "-m", commitMessage]);
    const branchCommit = runGit(target, ["rev-parse", "HEAD"]).stdout;
    runGit(target, ["checkout", "-f", "main"]);
    runGit(target, ["merge", "--no-ff", branch, "-m", `Merge ${branch}: ${commitMessage}`]);
    const mergeCommit = runGit(target, ["rev-parse", "HEAD"]).stdout;
    logger?.log("GIT", `merged ${branch} into main after verification and SonarQube gate`, { commit: mergeCommit, branchCommit });
    logger?.event("git.branch.merged", { branch, commit: mergeCommit, branchCommit });
    return { merged: true, commit: mergeCommit, branchCommit };
  } catch (error) {
    runGit(target, ["merge", "--abort"], { allowFailure: true });
    runGit(target, ["checkout", "-f", "main"], { allowFailure: true });
    return { merged: false, reason: error.message };
  }
}

function pullRequestUrl(stdout) {
  const text = String(stdout ?? "");
  const match = text.match(/https?:\/\/\S+\/pull\/\d+/);
  if (match) return match[0];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (/^https?:\/\//.test(trimmed)) return trimmed;
  }
  return null;
}

function pullRequestBody({ cycleId, testNames, branch, runDir }) {
  const tests = testNames.length > 0 ? testNames.map((name) => `- ${name}`).join("\n") : "- (none recorded)";
  return [
    "Automated Night Shift fix for human review — this branch was not merged automatically.",
    "",
    `- Cycle: ${cycleId ?? "unknown"}`,
    `- Branch: ${branch}`,
    `- Run artifacts: ${runDir}`,
    "",
    "Flaky tests addressed:",
    tests,
    "",
    "Checks completed before opening this pull request:",
    "- Fresh verification passed across new seeds and timezones.",
    "- SonarQube quality gate returned OK.",
    "",
    "Please review and merge when ready."
  ].join("\n");
}

/** Push the verified fix branch to origin and open a pull request with gh for human review. */
export function openVerifiedPullRequest({ cfg, branch, runDir, commitMessage, logger, testNames = [], cycleId }) {
  const target = cfg.targetDir;
  let pushed = false;
  let prUrl = null;
  try {
    const origin = runGit(target, ["remote", "get-url", "origin"], { allowFailure: true });
    if (!origin.ok || origin.stdout.length === 0) {
      return { opened: false, reason: "target repository has no origin remote" };
    }

    runGit(target, ["add", "-A"]);
    const status = runGit(target, ["status", "--porcelain"]).stdout;
    if (status.length === 0) {
      return { opened: false, reason: "Tirion made no changes to the repository" };
    }
    const patch = runGit(target, ["diff", "--cached"]).stdout;
    writeFileSync(join(runDir, "fix.patch"), `${patch}\n`);
    runGit(target, ["commit", "-m", commitMessage]);
    const branchCommit = runGit(target, ["rev-parse", "HEAD"]).stdout;

    const push = runGit(target, ["push", "-u", "origin", branch], { allowFailure: true });
    if (!push.ok) {
      const detail = push.stderr || push.stdout || `exit ${push.status}`;
      return { opened: false, reason: `git push failed: ${detail}` };
    }
    pushed = true;
    logger?.log("GIT", `pushed fix branch ${branch} to origin`, { branch, commit: branchCommit });
    logger?.event("git.branch.pushed", { branch, commit: branchCommit });

    const body = pullRequestBody({ cycleId, testNames, branch, runDir });
    const gh = spawnSync(
      cfg.ghBin ?? "gh",
      ["pr", "create", "--base", "main", "--head", branch, "--title", commitMessage, "--body", body],
      { cwd: target, encoding: "utf8" }
    );
    const ghStdout = typeof gh.stdout === "string" ? gh.stdout : "";
    const ghStderr = typeof gh.stderr === "string" ? gh.stderr : "";
    const ghError = gh.error?.message ?? null;
    if (ghError || gh.status !== 0) {
      runGit(target, ["push", "origin", "--delete", branch], { allowFailure: true });
      const detail = ghError ?? (ghStderr.trim() || ghStdout.trim() || `exit ${gh.status}`);
      logger?.log("GIT", `gh pr create failed for ${branch}`, { reason: detail });
      return { opened: false, reason: `gh pr create failed: ${detail}` };
    }
    prUrl = pullRequestUrl(ghStdout);
    if (!prUrl) {
      runGit(target, ["push", "origin", "--delete", branch], { allowFailure: true });
      const detail = `no pull request URL in gh output: ${ghStdout.trim() || "(empty)"}`;
      logger?.log("GIT", `gh pr create failed for ${branch}`, { reason: detail });
      return { opened: false, reason: `gh pr create failed: ${detail}` };
    }

    runGit(target, ["checkout", "-f", "main"]);
    logger?.log("GIT", `opened pull request ${prUrl} for ${branch}`, { prUrl, branch, commit: branchCommit });
    logger?.event("git.pr.opened", { branch, commit: branchCommit, prUrl, cycleId });
    return { opened: true, prUrl, branch, commit: branchCommit, branchCommit };
  } catch (error) {
    if (pushed && !prUrl) {
      runGit(target, ["push", "origin", "--delete", branch], { allowFailure: true });
    }
    return { opened: false, reason: error.message };
  }
}
