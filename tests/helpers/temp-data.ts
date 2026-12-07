/**
 * Temp dataPath helper: every test gets its own directory under TMPDIR,
 * removed afterwards. Nothing is written into the repo.
 */

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const roots: string[] = [];

export function makeTempDataPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "castmate-test-"));
  roots.push(dir);
  return dir;
}

process.on("exit", () => {
  for (const dir of roots) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort: a leftover temp dir must never fail the run
    }
  }
});
