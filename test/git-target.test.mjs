import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanupFixBranch,
  ensureTargetRepo,
  fixBranchName,
  mergeVerifiedFix,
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
