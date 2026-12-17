// Small dependency-free test harness for the demo service.
// Tests share one process (so module-level state leaks between them) and run in a seeded
// shuffle order. Together with TZ (set by the caller), that makes order/timezone flakes visible.
import cacheTests from "./tests/cache.test.mjs";
import dateTests from "./tests/date-label.test.mjs";
import mathTests from "./tests/math.test.mjs";

const args = process.argv.slice(2);
const seedIndex = args.indexOf("--seed");
const seed = seedIndex >= 0 ? Number.parseInt(args[seedIndex + 1] ?? "1", 10) : 1;

function mulberry32(seedValue) {
  let a = seedValue >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const allTests = [...cacheTests, ...dateTests, ...mathTests];
const ordered = shuffle(allTests, mulberry32(seed));
const results = [];
const startedAt = new Date().toISOString();
const start = performance.now();

for (const test of ordered) {
  try {
    await test.run();
    results.push({ name: test.name, passed: true });
  } catch (error) {
    results.push({ name: test.name, passed: false, error: error?.message ?? String(error) });
  }
}

const failed = results.filter((result) => !result.passed).length;
const report = {
  seed,
  tz: process.env.TZ ?? null,
  startedAt,
  durationMs: Math.round(performance.now() - start),
  total: results.length,
  passed: results.length - failed,
  failed,
  tests: results
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = failed === 0 ? 0 : 1;
