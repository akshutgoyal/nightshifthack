import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildTirionArgs, runTirionFix } from "../src/tirion.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_DIR = join(ROOT, "fixtures", "demo-repo");
const DEMO_STUB = join(ROOT, "fixtures", "demo-tirion.mjs");
const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix));

test("buildTirionArgs composes the headless build-mode invocation", () => {
  const args = buildTirionArgs({ targetDir: "/repo", prompt: "fix flaky tests", timeoutSeconds: 120 });
  assert.deepEqual(args.slice(0, 6), ["--cd", "/repo", "--mode", "build", "--access", "workspace"]);
  assert.equal(args[args.indexOf("--prompt") + 1], "fix flaky tests");
  assert.equal(args[args.indexOf("--timeout") + 1], "120");
  assert.equal(args[args.indexOf("--prompt-permission-mode") + 1], "allow-and-record");
  assert.ok(!args.includes("--allow-network"));
});

test("runTirionFix runs the demo stub on a temp copy of the fixture", async () => {
  const dir = tempDir("ns-tirion-");
  const target = join(dir, "repo");
  cpSync(FIXTURE_DIR, target, { recursive: true });

  const first = await runTirionFix({ bin: DEMO_STUB, targetDir: target, prompt: "fix flaky tests", timeoutSeconds: 30 });
  assert.equal(first.ok, true);
  assert.equal(first.exitCode, 0);
  assert.match(first.stdout, /keyless demo stub patched/);
  assert.match(readFileSync(join(target, "src", "date-label.js"), "utf8"), /getUTCFullYear/);
  assert.match(readFileSync(join(target, "tests", "cache.test.mjs"), "utf8"), /profileCache\.clear\(\)/);

  const second = await runTirionFix({ bin: DEMO_STUB, targetDir: target, prompt: "fix again", timeoutSeconds: 30 });
  assert.equal(second.ok, true);
  assert.match(second.stdout, /nothing to patch/);
});

test("runTirionFix surfaces non-zero exits, missing binaries and spawn errors", async () => {
  const dir = tempDir("ns-tirion-fail-");
  const failingScript = join(dir, "failing-tirion.mjs");
  writeFileSync(failingScript, "#!/usr/bin/env node\nconsole.error('nope');\nprocess.exit(7);\n");
  chmodSync(failingScript, 0o755);

  const failed = await runTirionFix({ bin: failingScript, targetDir: dir, prompt: "x", timeoutSeconds: 30 });
  assert.equal(failed.ok, false);
  assert.equal(failed.exitCode, 7);
  assert.match(failed.error, /code 7/);
  assert.match(failed.stderr, /nope/);

  const missing = await runTirionFix({ bin: join(dir, "does-not-exist"), targetDir: dir, prompt: "x", timeoutSeconds: 30 });
  assert.equal(missing.ok, false);
  assert.ok(missing.error);

  const thrown = await runTirionFix({
    bin: "x",
    targetDir: dir,
    prompt: "x",
    timeoutSeconds: 30,
    spawnImpl: () => { throw new Error("spawn boom"); }
  });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, "spawn boom");
});
