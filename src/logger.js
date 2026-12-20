import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { safePathWithin } from "./safe-path.js";
import { ensureDir } from "./storage.js";

/**
 * Timestamped, human-readable nightshift.log plus a machine-readable events.jsonl.
 * Every log line starts with an ISO-8601 timestamp so the 6-hour run log is self-contained.
 */
export function createLogger(logDir, { echo = true, stream = process.stdout, now = () => new Date(), baseDir = logDir } = {}) {
  const safeLogDir = safePathWithin(baseDir, logDir, "log directory");
  ensureDir(safeLogDir);
  const logFile = join(safeLogDir, "nightshift.log");
  const eventsFile = join(safeLogDir, "events.jsonl");

  const nowDate = () => {
    const value = now();
    return value instanceof Date ? value : new Date(value);
  };
  const nowIso = () => nowDate().toISOString();

  function log(step, message, data) {
    const suffix = data === undefined ? "" : ` ${JSON.stringify(data)}`;
    const line = `[${nowIso()}] [${step}] ${message}${suffix}`;
    appendFileSync(logFile, `${line}\n`);
    if (echo) stream.write(`${line}\n`);
  }

  function event(eventName, data = {}) {
    const record = { ts: nowIso(), event: eventName, ...data };
    appendFileSync(eventsFile, `${JSON.stringify(record)}\n`);
  }

  return { logDir: safeLogDir, logFile, eventsFile, nowDate, nowIso, log, event };
}
