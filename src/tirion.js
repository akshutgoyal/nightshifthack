import { spawn } from "node:child_process";

/**
 * Build the headless Tirion invocation. `tirion --prompt` runs one prompt without the TUI;
 * build mode + workspace access lets it edit the target repository, and allow-and-record
 * answers ordinary permission prompts unattended while never approving network access
 * (Tirion still refuses network requests without --allow-network, which we do not pass).
 */
export function buildTirionArgs({ targetDir, prompt, timeoutSeconds }) {
  return [
    "--cd", targetDir,
    "--mode", "build",
    "--access", "workspace",
    "--quiet",
    "--prompt", prompt,
    "--format", "text",
    "--prompt-permission-mode", "allow-and-record",
    "--timeout", String(timeoutSeconds)
  ];
}

/** Run Tirion headlessly in the target repo. Never throws; returns a structured result. */
export function runTirionFix({ bin = "tirion", targetDir, prompt, timeoutSeconds = 900, spawnImpl = spawn, env = process.env }) {
  return new Promise((resolve) => {
    const args = buildTirionArgs({ targetDir, prompt, timeoutSeconds });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let hardTimer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve(result);
    };

    let child;
    try {
      child = spawnImpl(bin, args, { cwd: targetDir, env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ ok: false, exitCode: null, signal: null, stdout: "", stderr: "", error: error.message, timedOut: false });
      return;
    }

    // Tirion enforces --timeout itself; this is only a safety net in case the child wedges.
    hardTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, (timeoutSeconds + 30) * 1000);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ ok: false, exitCode: null, signal: null, stdout, stderr, error: error.message, timedOut: false });
    });
    child.on("close", (code, signal) => {
      const signalSuffix = signal ? ` (${signal})` : "";
      const error = code === 0 ? undefined : `Tirion exited with code ${code ?? "null"}${signalSuffix}`;
      finish({
        ok: code === 0,
        exitCode: code,
        signal,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error,
        timedOut: signal === "SIGKILL"
      });
    });
  });
}
