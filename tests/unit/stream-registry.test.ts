/**
 * Stream registry: add/remove, per-channel limit, channel isolation.
 */

import { describe, expect, it } from "bun:test";
import { DEFAULT_MAX_STREAMS, StreamRegistry } from "../../src/services/stream-registry";
import type { StreamEntry } from "../../src/types";

function entry(path: string, userId: number, channelId: number, startedAt = 0): StreamEntry {
  return { path, userId, channelId, protocol: "rtmp", startedAt };
}

describe("StreamRegistry", () => {
  it("adds and removes a stream", () => {
    const reg = new StreamRegistry();
    expect(reg.add(entry("live/1-a", 1, 10)).ok).toBe(true);
    expect(reg.has("live/1-a")).toBe(true);
    expect(reg.countForChannel(10)).toBe(1);
    const removed = reg.remove("live/1-a");
    expect(removed?.path).toBe("live/1-a");
    expect(reg.countForChannel(10)).toBe(0);
    expect(reg.remove("live/1-a")).toBeUndefined();
  });

  it("defaults to 6 streams per channel (CMATE-015)", () => {
    const reg = new StreamRegistry();
    expect(reg.maxStreams()).toBe(DEFAULT_MAX_STREAMS);
    for (let i = 0; i < DEFAULT_MAX_STREAMS; i++) {
      expect(reg.add(entry(`live/${i}-u`, i, 10, i)).ok).toBe(true);
    }
    const result = reg.add(entry("live/99-u", 99, 10));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("limit");
    expect(reg.countForChannel(10)).toBe(DEFAULT_MAX_STREAMS);
  });

  it("reads the limit from a function, so a setting change applies live", () => {
    let max = 2;
    const reg = new StreamRegistry(() => max);
    reg.add(entry("live/1-a", 1, 5));
    reg.add(entry("live/2-b", 2, 5));
    expect(reg.isFull(5)).toBe(true);
    max = 3;
    expect(reg.isFull(5)).toBe(false);
    expect(reg.add(entry("live/3-c", 3, 5)).ok).toBe(true);
  });

  it("keeps the channels isolated: a full channel does not block another", () => {
    const reg = new StreamRegistry(() => 1);
    expect(reg.add(entry("live/1-a", 1, 10)).ok).toBe(true);
    expect(reg.isFull(10)).toBe(true);
    expect(reg.isFull(20)).toBe(false);
    expect(reg.add(entry("live/2-b", 2, 20)).ok).toBe(true);
    expect(reg.countForChannel(10)).toBe(1);
    expect(reg.countForChannel(20)).toBe(1);
  });

  it("refuses a duplicate path and a second stream per user", () => {
    const reg = new StreamRegistry();
    reg.add(entry("live/1-a", 1, 10));
    expect(reg.add(entry("live/1-a", 2, 10))).toMatchObject({ ok: false, reason: "duplicate" });
    expect(reg.add(entry("live/1-other", 1, 11))).toMatchObject({ ok: false, reason: "duplicate" });
  });

  it("lists a channel oldest first and removes it wholesale", () => {
    const reg = new StreamRegistry();
    reg.add(entry("live/2-b", 2, 10, 200));
    reg.add(entry("live/1-a", 1, 10, 100));
    reg.add(entry("live/3-c", 3, 11, 50));
    expect(reg.listChannel(10).map((e) => e.path)).toEqual(["live/1-a", "live/2-b"]);
    const removed = reg.removeChannel(10);
    expect(removed.length).toBe(2);
    expect(reg.countForChannel(10)).toBe(0);
    expect(reg.countForChannel(11)).toBe(1);
  });

  it("patches bridge handles onto a running entry", () => {
    const reg = new StreamRegistry();
    reg.add(entry("live/1-a", 1, 10));
    const updated = reg.update("live/1-a", { streamId: 7, processId: 1234, protocol: "srt" });
    expect(updated?.streamId).toBe(7);
    expect(updated?.processId).toBe(1234);
    expect(updated?.protocol).toBe("srt");
    expect(reg.update("live/nope", { streamId: 1 })).toBeUndefined();
  });

  it("falls back to 6 for a nonsensical limit", () => {
    expect(new StreamRegistry(() => 0).maxStreams()).toBe(DEFAULT_MAX_STREAMS);
    expect(new StreamRegistry(() => Number.NaN).maxStreams()).toBe(DEFAULT_MAX_STREAMS);
    expect(new StreamRegistry(() => -3).maxStreams()).toBe(DEFAULT_MAX_STREAMS);
    expect(new StreamRegistry(() => 2.9).maxStreams()).toBe(2);
  });
});
