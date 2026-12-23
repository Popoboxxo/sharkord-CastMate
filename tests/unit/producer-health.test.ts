import { describe, it, expect } from "bun:test";
import { sampleProducerHealth, type ProducerLike } from "../../src/services/stream-manager";

function fakeProducer(stats: Array<Record<string, unknown>>): ProducerLike {
  return {
    id: "p1",
    kind: "video",
    close: () => {},
    observer: { on: () => {} },
    getStats: async () => stats as never,
  };
}

describe("sampleProducerHealth (video inbound-rtp diagnostic)", () => {
  it("aggregates inbound-rtp packets/bytes/frames/score", async () => {
    const health = await sampleProducerHealth(fakeProducer([
      { type: "inbound-rtp", packetCount: 120, byteCount: 48000, framesDecoded: 30, score: 10 },
      { type: "inbound-rtp", packetCount: 5, byteCount: 2000, framesDecoded: 2, score: 10 },
      { type: "outbound-rtp", packetCount: 999, byteCount: 999, framesDecoded: 999, score: 0 },
    ]));
    expect(health).toEqual({ packets: 125, bytes: 50000, framesDecoded: 32, score: 20 });
  });

  it("detects the black-tile case: packets > 0 but 0 framesDecoded", async () => {
    const health = await sampleProducerHealth(fakeProducer([
      { type: "inbound-rtp", packetCount: 42, byteCount: 16000, framesDecoded: 0, score: 0 },
    ]));
    expect(health).toEqual({ packets: 42, bytes: 16000, framesDecoded: 0, score: 0 });
    expect(health!.packets).toBeGreaterThan(0);
    expect(health!.framesDecoded).toBe(0);
  });

  it("returns null when the producer has no getStats", async () => {
    const p: ProducerLike = { id: "p", kind: "video", close: () => {}, observer: { on: () => {} } };
    expect(await sampleProducerHealth(p)).toBeNull();
    expect(await sampleProducerHealth(undefined)).toBeNull();
  });

  it("returns null when getStats throws or has no inbound-rtp entries", async () => {
    expect(await sampleProducerHealth(fakeProducer([{ type: "outbound-rtp", packetCount: 1 }]))).toBeNull();
    const throwing: ProducerLike = {
      id: "p", kind: "video", close: () => {}, observer: { on: () => {} },
      getStats: async () => { throw new Error("boom"); },
    };
    expect(await sampleProducerHealth(throwing)).toBeNull();
  });
});
