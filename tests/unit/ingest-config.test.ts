/**
 * Ingest config generator (CMATE-027): registered paths only, no secrets,
 * written under ctx.dataPath with mode 0600.
 */

import { describe, expect, it } from "bun:test";
import { stat } from "fs/promises";
import {
  INGEST_CONFIG_FILE,
  ingestConfigPath,
  renderIngestConfig,
  writeIngestConfig,
} from "../../src/services/ingest-config";
import type { Registration } from "../../src/types";
import { makeTempDataPath } from "../helpers/temp-data";

function reg(path: string, userId: number, secretHash: string | null = "a".repeat(64)): Registration {
  return {
    userId,
    path,
    slug: path.split("-").pop() ?? "user",
    displayName: `User ${userId}`,
    createdAt: 1,
    secretUpdatedAt: 2,
    secretHash,
  };
}

describe("renderIngestConfig", () => {
  it("lists exactly the registered paths and nothing else", () => {
    const yaml = renderIngestConfig([reg("live/1-alice", 1), reg("live/2-bob", 2)]);
    expect(yaml).toContain('"live/1-alice":');
    expect(yaml).toContain('"live/2-bob":');
    expect(yaml.match(/source: publisher/g)?.length).toBe(2);
  });

  it("never contains a secret or a hash", () => {
    const yaml = renderIngestConfig([reg("live/1-alice", 1, "deadbeef".repeat(8))]);
    expect(yaml).not.toContain("deadbeef");
    expect(yaml).not.toMatch(/pass(word)?:/i);
  });

  it("is empty-safe: no paths means no path keys", () => {
    const yaml = renderIngestConfig([]);
    expect(yaml).toContain("paths:");
    expect(yaml).not.toContain("source: publisher");
    expect(yaml).toContain("no registered paths");
  });

  it("sorts paths so the file is stable between writes", () => {
    const a = renderIngestConfig([reg("live/2-b", 2), reg("live/1-a", 1)]);
    const b = renderIngestConfig([reg("live/1-a", 1), reg("live/2-b", 2)]);
    expect(a).toBe(b);
    expect(a.indexOf("live/1-a")).toBeLessThan(a.indexOf("live/2-b"));
  });
});

describe("writeIngestConfig", () => {
  it("writes the file under dataPath with mode 0600", async () => {
    const dataPath = makeTempDataPath();
    const written = await writeIngestConfig(dataPath, [reg("live/1-a", 1)]);
    expect(written).toBe(ingestConfigPath(dataPath));
    expect(written.endsWith(INGEST_CONFIG_FILE)).toBe(true);
    const info = await stat(written);
    expect(info.mode & 0o777).toBe(0o600);
    expect(await Bun.file(written).text()).toContain('"live/1-a":');
  });

  it("leaves no temp file next to it", async () => {
    const dataPath = makeTempDataPath();
    await writeIngestConfig(dataPath, []);
    const files = Array.from(new Bun.Glob("*").scanSync(dataPath));
    expect(files).toEqual([INGEST_CONFIG_FILE]);
  });
});
