import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLogger } from "../src/logger.js";
import { readNumberedJsonFiles } from "../src/rounds.js";
import { ensureDir, readJsonIfExists, readJsonLines, writeJson, writeJsonAtomic } from "../src/storage.js";

const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix));

test("createLogger writes timestamped log lines and JSONL events with an injected clock", () => {
  const dir = tempDir("ns-logger-");
  const fixed = new Date("2026-12-17T22:00:00.000Z");
  const logger = createLogger(dir, { echo: false, now: () => fixed });
  assert.equal(logger.nowIso(), fixed.toISOString());
  assert.equal(logger.nowDate().toISOString(), fixed.toISOString());
  logger.log("STEP", "hello", { n: 1 });
  logger.log("STEP", "plain");
  logger.event("thing.happened", { ok: true });

  const logText = readFileSync(logger.logFile, "utf8");
  assert.match(logText, /^\[2026-12-17T22:00:00\.000Z\] \[STEP\] hello \{"n":1\}$/m);
  assert.match(logText, /^\[2026-12-17T22:00:00\.000Z\] \[STEP\] plain$/m);
  const events = readJsonLines(logger.eventsFile);
  assert.deepEqual(events, [{ ts: fixed.toISOString(), event: "thing.happened", ok: true }]);

  let echoed = "";
  const echoLogger = createLogger(tempDir("ns-logger-echo-"), { stream: { write: (chunk) => { echoed += chunk; } }, now: () => "2026-01-01T00:00:00.000Z" });
  echoLogger.log("ECHO", "visible");
  assert.match(echoed, /\[ECHO\] visible/);
  assert.match(echoed, /^\[2026-01-01T00:00:00\.000Z\]/);
});

test("storage helpers write, read and tolerate corrupt files", () => {
  const dir = tempDir("ns-storage-");
  const file = join(dir, "nested", "data.json");
  writeJson(file, { a: 1 });
  assert.deepEqual(readJsonIfExists(file), { a: 1 });
  writeJsonAtomic(file, { a: 2 });
  assert.deepEqual(readJsonIfExists(file), { a: 2 });
  assert.equal(readJsonIfExists(join(dir, "missing.json")), undefined);

  const corrupt = join(dir, "corrupt.json");
  writeFileSync(corrupt, "{oops");
  assert.equal(readJsonIfExists(corrupt), undefined);

  const linesFile = join(dir, "lines.jsonl");
  writeFileSync(linesFile, '{"ok":1}\nnot-json\n\n{"ok":2}\n');
  assert.deepEqual(readJsonLines(linesFile), [{ ok: 1 }, { ok: 2 }]);
  assert.deepEqual(readJsonLines(join(dir, "nope.jsonl")), []);

  const extraDir = join(dir, "ensured");
  ensureDir(extraDir);
  assert.equal(existsSync(extraDir), true);
});

test("readNumberedJsonFiles orders numerically, filters names and skips corrupt JSON", () => {
  const dir = tempDir("ns-rounds-");
  writeFileSync(join(dir, "round-10.json"), JSON.stringify({ round: 10 }));
  writeFileSync(join(dir, "round-2.json"), JSON.stringify({ round: 2 }));
  writeFileSync(join(dir, "round-1.json"), JSON.stringify({ round: 1 }));
  writeFileSync(join(dir, "round-3.json"), "{corrupt");
  writeFileSync(join(dir, "verify-round-1.json"), JSON.stringify({ round: "verify" }));
  writeFileSync(join(dir, "notes.txt"), "ignored");
  appendFileSync(join(dir, "round-4.json"), "{broken");

  const rounds = readNumberedJsonFiles(dir, "round");
  assert.deepEqual(rounds.map((item) => item.round), [1, 2, 10]);
  assert.deepEqual(readNumberedJsonFiles(dir, "verify-round").map((item) => item.round), ["verify"]);
  assert.deepEqual(readNumberedJsonFiles(join(dir, "missing"), "round"), []);
});
