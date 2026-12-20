import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

function canonicalize(pathValue) {
  let existing = pathValue;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const existingReal = existsSync(existing) ? realpathSync(existing) : existing;
  const remainder = relative(existing, pathValue);
  return remainder.length > 0 ? resolve(existingReal, remainder) : existingReal;
}

/**
 * Resolve `candidate` and refuse any path outside `baseDir` (canonicalizing existing ancestors
 * with realpathSync so `..` and symlink escapes are rejected). Returns the canonical path.
 */
export function safePathWithin(baseDir, candidate, label = "path") {
  if (typeof candidate !== "string" || candidate.trim().length === 0) {
    throw new Error(`${label} must be a non-empty path`);
  }
  const resolvedBase = resolve(baseDir);
  const base = canonicalize(resolvedBase);
  const resolvedCandidate = isAbsolute(candidate) ? resolve(candidate) : resolve(resolvedBase, candidate);
  const canonical = canonicalize(resolvedCandidate);
  if (canonical !== base && !canonical.startsWith(base + sep)) {
    throw new Error(`${label} must stay inside ${resolvedBase}`);
  }
  return canonical;
}
