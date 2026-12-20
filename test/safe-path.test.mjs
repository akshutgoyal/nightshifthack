import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { safePathWithin } from "../src/safe-path.js";

test("safePathWithin accepts paths inside the base directory", () => {
  const root = mkdtempSync(join(tmpdir(), "ns-safepath-"));
  const base = join(root, "base");
  mkdirSync(base, { recursive: true });

  assert.equal(safePathWithin(base, "child/file.json"), join(base, "child", "file.json"));
  assert.equal(safePathWithin(base, join(base, "nested", "deep", "file.json")), join(base, "nested", "deep", "file.json"));
  assert.equal(safePathWithin(base, base), base);
});

test("safePathWithin rejects empty, parent-escaping and outside paths", () => {
  const root = mkdtempSync(join(tmpdir(), "ns-safepath-bad-"));
  const base = join(root, "base");
  mkdirSync(base, { recursive: true });
  mkdirSync(join(root, "outside"), { recursive: true });

  assert.throws(() => safePathWithin(base, ""), /must be a non-empty path/);
  assert.throws(() => safePathWithin(base, "  "), /must be a non-empty path/);
  assert.throws(() => safePathWithin(base, "../outside/file.json"), /must stay inside/);
  assert.throws(() => safePathWithin(base, join(root, "outside", "file.json")), /must stay inside/);
  assert.throws(() => safePathWithin(base, "../base-sibling"), /must stay inside/);
});

test("safePathWithin rejects symlink escapes and canonicalizes existing symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "ns-safepath-link-"));
  const base = join(root, "base");
  mkdirSync(base, { recursive: true });
  mkdirSync(join(root, "outside"), { recursive: true });
  symlinkSync(join(root, "outside"), join(base, "escape"));
  symlinkSync(base, join(root, "base-link"));

  assert.throws(() => safePathWithin(base, "escape/secret.txt"), /must stay inside/);
  assert.equal(safePathWithin(join(root, "base-link"), "child/file.json"), join(base, "child", "file.json"));
});
