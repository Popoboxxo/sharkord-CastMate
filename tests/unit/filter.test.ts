import { describe, expect, test } from "bun:test";
import { filterStreams } from "../../src/client/filter";

const streams = [
  { displayName: "Alice", path: "alice-1", protocol: "webrtc" },
  { displayName: "Bob", path: "bob-2", protocol: "hls" },
];

describe("filterStreams", () => {
  test("empty query returns all", () => {
    expect(filterStreams(streams, "")).toEqual(streams);
  });
  test("matches name, path and protocol case-insensitively", () => {
    expect(filterStreams(streams, "ALICE")).toEqual([streams[0]]);
    expect(filterStreams(streams, "bob-2")).toEqual([streams[1]]);
    expect(filterStreams(streams, "HLS")).toEqual([streams[1]]);
  });
  test("no match returns empty", () => {
    expect(filterStreams(streams, "zzz")).toEqual([]);
  });
});
