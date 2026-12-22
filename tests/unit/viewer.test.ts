/**
 * HLS viewer URLs: MediaMTX serves HLS on its own HTTP port (8888), the URL is
 * http://<host>:<port>/<path>/index.m3u8. No secret is ever part of it.
 */

import { describe, expect, it } from "bun:test";
import { buildHlsUrl, DEFAULT_HLS_PORT, hlsPath } from "../../src/services/viewer";

describe("hlsPath", () => {
  it("keeps the slash of a MediaMTX path as a separator", () => {
    expect(hlsPath("live/1-alice")).toBe("live/1-alice");
  });

  it("normalizes leading, trailing and doubled slashes", () => {
    expect(hlsPath("/live/1-alice/")).toBe("live/1-alice");
    expect(hlsPath("live//1-alice")).toBe("live/1-alice");
  });

  it("escapes every segment (no #, ?, space or non-ASCII leaks into the URL)", () => {
    expect(hlsPath("live/1 Jürgen#x")).toBe("live/1%20J%C3%BCrgen%23x");
  });
});

describe("buildHlsUrl", () => {
  it("defaults to http on port 8888", () => {
    expect(buildHlsUrl({ host: "stream.local", path: "live/1-alice" })).toBe(
      `http://stream.local:${DEFAULT_HLS_PORT}/live/1-alice/index.m3u8`,
    );
  });

  it("uses the given port", () => {
    expect(buildHlsUrl({ host: "stream.local", port: 9888, path: "live/1-alice" })).toBe(
      "http://stream.local:9888/live/1-alice/index.m3u8",
    );
  });

  it("keeps a scheme and port that the host already carries (override wins)", () => {
    expect(buildHlsUrl({ host: "https://edge.example.com:8443", port: 8888, path: "live/2-bob" })).toBe(
      "https://edge.example.com:8443/live/2-bob/index.m3u8",
    );
  });

  it("ignores a trailing slash or path on the host", () => {
    expect(buildHlsUrl({ host: "http://stream.local/hls/", path: "live/1-a" })).toBe(
      "http://stream.local:8888/live/1-a/index.m3u8",
    );
  });

  it("can force https", () => {
    expect(buildHlsUrl({ host: "stream.local", path: "live/1-a", secure: true })).toBe(
      "https://stream.local:8888/live/1-a/index.m3u8",
    );
  });

  it("escapes the path", () => {
    expect(buildHlsUrl({ host: "stream.local", path: "live/1 a?b" })).toBe(
      "http://stream.local:8888/live/1%20a%3Fb/index.m3u8",
    );
  });

  it("refuses to build an empty stream instead of producing a black box", () => {
    expect(() => buildHlsUrl({ host: "stream.local", path: "" })).toThrow();
    expect(() => buildHlsUrl({ host: "stream.local", path: "///" })).toThrow();
  });

  it("refuses an empty host", () => {
    expect(() => buildHlsUrl({ host: "  ", path: "live/1-a" })).toThrow();
  });
});
