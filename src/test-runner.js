import { spawn } from "node:child_process";

/** Parse the JSON report printed by the target repository's test runner. */
export function parseTestReport(stdout) {
  const start = stdout.indexOf("{");
  if (start === -1) return { parsed: false, error: "test runner produced no JSON output" };
  try {
    const parsed = JSON.parse(stdout.slice(start));
    if (!Array.isArray(parsed.tests)) return { parsed: false, error: "test report has no tests array" };
    return { parsed: true, report: parsed };
  } catch (error) {
    return { parsed: false, error: `invalid JSON from test runner: ${error.message}` };
  }
}

/**
 * Run the target repo's own test harness once with a seeded order and timezone.
 * Resolves to `{ ok, seed, timezone, tests, passed, failed }`; `ok` means the suite ran and
 * produced a valid report (individual failing tests are reported through `tests`/`failed`).
 */
export function runTestSuite({ targetDir, seed, timezone, timeoutMs = 30_000, env = process.env, spawnImpl = spawn }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(process.execPath, ["run-tests.mjs", "--seed", String(seed)], {
        cwd: targetDir,
        env: { ...env, TZ: timezone },
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      resolve({ ok: false, seed, timezone, error: error.message, tests: [], passed: 0, failed: 0 });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ ok: false, seed, timezone, error: error.message, tests: [], passed: 0, failed: 0 });
    });
    child.on("close", (code, signal) => {
      if (timedOut) {
        finish({ ok: false, seed, timezone, error: `test runner timed out after ${timeoutMs}ms`, tests: [], passed: 0, failed: 0 });
        return;
      }
      const parsed = parseTestReport(stdout);
      if (!parsed.parsed) {
        finish({
          ok: false,
          seed,
          timezone,
          exitCode: code,
          signal,
          error: parsed.error,
          stderrPreview: stderr.trim().slice(0, 500),
          tests: [],
          passed: 0,
          failed: 0
        });
        return;
      }
      const report = parsed.report;
      finish({
        ok: true,
        seed,
        timezone,
        exitCode: code,
        signal,
        tests: report.tests,
        passed: Number.isInteger(report.passed) ? report.passed : report.tests.filter((test) => test.passed).length,
        failed: Number.isInteger(report.failed) ? report.failed : report.tests.filter((test) => !test.passed).length
      });
    });
  });
}
