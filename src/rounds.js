import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonIfExists } from "./storage.js";

/** Read `prefix-1.json`, `prefix-2.json`, ... from a directory, ordered by their numeric index. */
export function readNumberedJsonFiles(dir, prefix) {
  if (!existsSync(dir)) return [];
  const pattern = new RegExp(`^${prefix}-(\\d+)\\.json$`);
  return readdirSync(dir)
    .map((file) => ({ file, match: pattern.exec(file) }))
    .filter((entry) => entry.match !== null)
    .map((entry) => ({ index: Number(entry.match[1]), file: entry.file }))
    .sort((a, b) => a.index - b.index)
    .map(({ file }) => readJsonIfExists(join(dir, file)))
    .filter((value) => value !== undefined);
}
