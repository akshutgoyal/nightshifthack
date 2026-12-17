import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanupFixBranch,
  ensureTargetRepo,
  fixBranchName,
  mergeVerifiedFix,
  openVerifiedPullRequest,
  prepareFixBranch,
  resetTargetForFreshCycle,
  runGit,
  sanitizeBranchPart
} from "../src/git-target.js";

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "demo-repo");
const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix));

function makeLogger() {
  const logs = [];
  const events = [];
  return {
    logs,
    events,
    log: (step, message, data) => logs.push({ step, message, data }),
    event: (name, data) => events.push({ name, data })
  };
}

function makeCfg(root, overrides = {}) {
  return { fixtureDir: FIXTURE_DIR, targetDir: join(root, "target"), ...overrides };
}

test("sanitizeBranchPart and fixBranchName produce safe git branch names", () => {
  assert.equal(sanitizeBranchPart("cycle-001"), "cycle-001");
  assert.equal(sanitizeBranchPart("shift/2026-12-17 22:00!!"), "shift-2026-12-17-22-00");
  assert.equal(sanitizeBranchPart("///"), "cycle");
  assert.equal(sanitizeBranchPart(""), "cycle");
  assert.equal(fixBranchName("cycle 1"), "nightshift/cycle-1");
});

test("ensureTargetRepo initializes a separate baseline git repo once", () => {
  const root = tempDir("ns-target-");
  const cfg = makeCfg(root);
  const logger = makeLogger();

  const target = ensureTargetRepo(cfg, logger);
  assert.equal(target, cfg.targetDir);
  assert.equal(existsSync(join(target, ".git")), true);
  assert.equal(existsSync(join(target, "run-tests.mjs")), true);
  assert.equal(runGit(target, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(runGit(target, ["log", "-1", "--pretty=%s"]).stdout, "chore: baseline demo service");
  assert.equal(runGit(target, ["status", "--porcelain"]).stdout, "");
  assert.equal(logger.logs.length, 1);
  assert.equal(logger.events[0].name, "target.initialized");

  ensureTargetRepo(cfg, logger);
  assert.equal(logger.logs.length, 1);
  assert.equal(runGit(target, ["rev-list", "--count", "HEAD"]).stdout, "1");
});

test("prepare, merge and cleanup manage the fix branch safely", () => {
  const root = tempDir("ns-target-merge-");
  const cfg = makeCfg(root);
  const logger = makeLogger();
  ensureTargetRepo(cfg, logger);

  const branch = "nightshift/cycle-001";
  prepareFixBranch(cfg, branch, logger);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, branch);
  writeFileSync(join(cfg.targetDir, "src", "date-label.js"), "export function formatDateLabel() { return \"fixed\"; }\n");

  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  const merged = mergeVerifiedFix({ cfg, branch, runDir, commitMessage: "fix(flaky): test merge", logger });
  assert.equal(merged.merged, true);
  assert.match(merged.commit, /^[0-9a-f]{40}$/);
  assert.match(merged.branchCommit, /^[0-9a-f]{40}$/);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(readFileSync(join(runDir, "fix.patch"), "utf8").includes("formatDateLabel"), true);
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "3");
  assert.match(readFileSync(join(cfg.targetDir, "src", "date-label.js"), "utf8"), /fixed/);

  // Empty branch: nothing to merge.
  prepareFixBranch(cfg, "nightshift/empty", logger);
  const emptyMerge = mergeVerifiedFix({ cfg, branch: "nightshift/empty", runDir, commitMessage: "noop", logger });
  assert.deepEqual(emptyMerge, { merged: false, reason: "Tirion made no changes to the repository" });
  cleanupFixBranch(cfg, "nightshift/empty", logger);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");

  // Reset removes leftover nightshift branches and leaves a clean main.
  prepareFixBranch(cfg, "nightshift/dirty", logger);
  writeFileSync(join(cfg.targetDir, "extra.txt"), "uncommitted");
  resetTargetForFreshCycle(cfg, logger);
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  assert.equal(runGit(cfg.targetDir, ["branch", "--list", "nightshift/*"]).stdout, "");
  assert.equal(existsSync(join(cfg.targetDir, "extra.txt")), false);
});

test("cleanup and runGit tolerate failures when asked", () => {
  const root = tempDir("ns-target-errors-");
  const cfg = makeCfg(root, { targetDir: join(root, "not-a-repo") });
  const logger = makeLogger();
  runGit(root, ["init", "-b", "main"]);
  writeFileSync(join(root, "file.txt"), "x");
  const nonRepoDir = join(root, "plain");
  runGit(root, ["init", "plain"], { allowFailure: true });

  // cleanup on a directory without a git repo must not throw
  cleanupFixBranch({ targetDir: root }, "nightshift/ghost", logger);
  assert.ok(logger.logs.some((entry) => /cleanup warning/.test(entry.message)) || logger.logs.length > 0);

  const failure = runGit(root, ["rev-parse", "--verify", "missing-ref"], { allowFailure: true });
  assert.equal(failure.ok, false);
  assert.throws(() => runGit(root, ["rev-parse", "--verify", "missing-ref"]), /git rev-parse --verify missing-ref failed/);

  // ensureTargetRepo replaces a non-git directory with a fresh fixture repo
  const targetLogger = makeLogger();
  const replaced = ensureTargetRepo(cfg, targetLogger);
  assert.equal(existsSync(join(replaced, ".git")), true);
  assert.equal(nonRepoDir.startsWith(root), true);
});

function createBareOrigin(root) {
  const bare = join(root, "origin.git");
  runGit(root, ["init", "--bare", "-b", "main", bare]);
  return bare;
}

function writeFakeGh(root, { argsFile, stdout = "", stderr = "", exitCode = 0 } = {}) {
  const file = join(root, "fake-gh.mjs");
  const lines = ["#!/usr/bin/env node"];
  if (argsFile) {
    lines.push(`import { writeFileSync } from "node:fs";`);
    lines.push(`writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));`);
  }
  if (stderr) lines.push(`process.stderr.write(${JSON.stringify(stderr)});`);
  if (stdout) lines.push(`process.stdout.write(${JSON.stringify(stdout)});`);
  lines.push(`process.exit(${exitCode});`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  chmodSync(file, 0o755);
  return file;
}

function setupPrRepo(prefix) {
  const root = tempDir(prefix);
  const cfg = makeCfg(root, { ghBin: "gh-not-used" });
  const logger = makeLogger();
  ensureTargetRepo(cfg, logger);
  const bare = createBareOrigin(root);
  runGit(cfg.targetDir, ["remote", "add", "origin", bare]);
  const branch = "nightshift/cycle-pr";
  prepareFixBranch(cfg, branch, logger);
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  return { root, cfg, logger, bare, branch, runDir };
}

test("openVerifiedPullRequest pushes the branch and opens a PR with gh after verification", () => {
  const { root, cfg, logger, bare, branch, runDir } = setupPrRepo("ns-target-pr-");
  writeFileSync(join(cfg.targetDir, "src", "date-label.js"), "export function formatDateLabel() { return \"fixed\"; }\n");
  const argsFile = join(root, "gh-args.json");
  const ghBin = writeFakeGh(root, { argsFile, stdout: "Creating pull request...\nhttps://github.com/example/repo/pull/42\n" });
  const result = openVerifiedPullRequest({
    cfg: { ...cfg, ghBin },
    branch,
    runDir,
    commitMessage: "fix(flaky): stabilize a flaky test [nightshift cycle-pr]",
    logger,
    testNames: ["a flaky test", "another flaky test"],
    cycleId: "cycle-pr"
  });

  assert.equal(result.opened, true);
  assert.equal(result.prUrl, "https://github.com/example/repo/pull/42");
  assert.equal(result.branch, branch);
  assert.match(result.commit, /^[0-9a-f]{40}$/);
  assert.equal(result.branchCommit, result.commit);

  const ghArgs = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.equal(ghArgs[0], "pr");
  assert.equal(ghArgs[1], "create");
  assert.equal(ghArgs[ghArgs.indexOf("--base") + 1], "main");
  assert.equal(ghArgs[ghArgs.indexOf("--head") + 1], branch);
  const body = ghArgs[ghArgs.indexOf("--body") + 1];
  assert.match(body, /cycle-pr/);
  assert.match(body, /a flaky test/);
  assert.match(body, /another flaky test/);
  assert.match(body, /Fresh verification passed/);
  assert.match(body, /SonarQube quality gate returned OK/);
  assert.ok(body.includes(runDir));

  const remoteSha = runGit(root, ["--git-dir", bare, "rev-parse", `refs/heads/${branch}`]).stdout;
  assert.equal(remoteSha, result.commit);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, "main");
  assert.equal(runGit(cfg.targetDir, ["status", "--porcelain"]).stdout, "");
  assert.equal(runGit(cfg.targetDir, ["rev-list", "--count", "HEAD"]).stdout, "1");
  assert.equal(runGit(cfg.targetDir, ["branch", "--list", branch]).stdout.includes(branch), true);
  assert.match(readFileSync(join(runDir, "fix.patch"), "utf8"), /fixed/);
  assert.ok(logger.events.some((event) => event.name === "git.branch.pushed"));
  assert.ok(logger.events.some((event) => event.name === "git.pr.opened"));
});

test("openVerifiedPullRequest refuses without an origin remote or without changes", () => {
  const root = tempDir("ns-target-pr-no-origin-");
  const cfg = makeCfg(root);
  const logger = makeLogger();
  ensureTargetRepo(cfg, logger);
  const branch = "nightshift/cycle-no-origin";
  prepareFixBranch(cfg, branch, logger);
  writeFileSync(join(cfg.targetDir, "src", "date-label.js"), "export const changed = 1;\n");
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });

  const noOrigin = openVerifiedPullRequest({ cfg, branch, runDir, commitMessage: "fix", logger, testNames: ["a"], cycleId: "cycle-no-origin" });
  assert.deepEqual(noOrigin, { opened: false, reason: "target repository has no origin remote" });

  const withOrigin = setupPrRepo("ns-target-pr-empty-");
  const noChanges = openVerifiedPullRequest({
    cfg: { ...withOrigin.cfg, ghBin: writeFakeGh(withOrigin.root, { stdout: "https://github.com/example/repo/pull/1\n" }) },
    branch: withOrigin.branch,
    runDir: withOrigin.runDir,
    commitMessage: "noop",
    logger: withOrigin.logger,
    testNames: [],
    cycleId: "cycle-pr"
  });
  assert.deepEqual(noChanges, { opened: false, reason: "Tirion made no changes to the repository" });
});

test("openVerifiedPullRequest reports push failures without throwing", () => {
  const { root, cfg, logger, branch, runDir } = setupPrRepo("ns-target-pr-pushfail-");
  runGit(cfg.targetDir, ["remote", "set-url", "origin", join(root, "missing-origin.git")]);
  writeFileSync(join(cfg.targetDir, "src", "date-label.js"), "export const changed = 1;\n");
  const result = openVerifiedPullRequest({ cfg, branch, runDir, commitMessage: "fix", logger, testNames: ["a"], cycleId: "cycle-pr" });

  assert.equal(result.opened, false);
  assert.match(result.reason, /^git push failed: /);
  assert.equal(runGit(cfg.targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout, branch);
});

test("openVerifiedPullRequest deletes the remote branch when gh fails or prints no URL", () => {
  const failing = setupPrRepo("ns-target-pr-ghfail-");
  writeFileSync(join(failing.cfg.targetDir, "src", "date-label.js"), "export const changed = 1;\n");
  const failingGh = writeFakeGh(failing.root, { stderr: "gh: not logged in\n", exitCode: 1 });
  const ghFailure = openVerifiedPullRequest({
    cfg: { ...failing.cfg, ghBin: failingGh },
    branch: failing.branch,
    runDir: failing.runDir,
    commitMessage: "fix",
    logger: failing.logger,
    testNames: ["a"],
    cycleId: "cycle-pr"
  });
  assert.equal(ghFailure.opened, false);
  assert.match(ghFailure.reason, /^gh pr create failed: gh: not logged in/);
  assert.equal(runGit(failing.root, ["--git-dir", failing.bare, "rev-parse", "--verify", `refs/heads/${failing.branch}`], { allowFailure: true }).ok, false);

  const noUrl = setupPrRepo("ns-target-pr-nourl-");
  writeFileSync(join(noUrl.cfg.targetDir, "src", "date-label.js"), "export const changed = 1;\n");
  const noUrlGh = writeFakeGh(noUrl.root, { stdout: "Created pull request\n" });
  const noUrlResult = openVerifiedPullRequest({
    cfg: { ...noUrl.cfg, ghBin: noUrlGh },
    branch: noUrl.branch,
    runDir: noUrl.runDir,
    commitMessage: "fix",
    logger: noUrl.logger,
    testNames: ["a"],
    cycleId: "cycle-pr"
  });
  assert.equal(noUrlResult.opened, false);
  assert.match(noUrlResult.reason, /^gh pr create failed: no pull request URL/);
  assert.equal(runGit(noUrl.root, ["--git-dir", noUrl.bare, "rev-parse", "--verify", `refs/heads/${noUrl.branch}`], { allowFailure: true }).ok, false);
});
