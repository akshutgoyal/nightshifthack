#!/usr/bin/env node
// KEYLESS DEMO STUB — not real Tirion.
// Used by `npm test` and the dry-run pull-the-plug demo so the workflow can be exercised with
// no model or Tirion credentials. It accepts the same `--cd <dir> ... --prompt <text>` shape as
// the real Tirion CLI and applies the two known fixes to the fixture repository.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const cdIndex = args.indexOf("--cd");
const targetDir = cdIndex >= 0 && args[cdIndex + 1] ? args[cdIndex + 1] : process.cwd();
const changed = [];

function patch(relativePath, replacements) {
  const file = join(targetDir, relativePath);
  if (!existsSync(file)) return;
  const before = readFileSync(file, "utf8");
  let after = before;
  for (const [search, replacement] of replacements) {
    after = after.replaceAll(search, replacement);
  }
  if (after !== before) {
    writeFileSync(file, after);
    changed.push(relativePath);
  }
}

patch("src/date-label.js", [
  ["date.getFullYear()", "date.getUTCFullYear()"],
  ["date.getMonth()", "date.getUTCMonth()"],
  ["date.getDate()", "date.getUTCDate()"]
]);

patch("tests/cache.test.mjs", [
  [
    'name: "cache: starts empty",\n    run() {\n      assert.equal(profileCache.size, 0, "cache should be empty before this test runs");',
    'name: "cache: starts empty",\n    run() {\n      profileCache.clear();\n      assert.equal(profileCache.size, 0, "cache should be empty before this test runs");'
  ]
]);

const summary = changed.length > 0
  ? `[fixtures/demo-tirion] keyless demo stub patched: ${changed.join(", ")}`
  : "[fixtures/demo-tirion] keyless demo stub found nothing to patch";
process.stdout.write(`${summary}\n`);
