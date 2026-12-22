/**
 * Fullscreen viewer state: pure reducer, so the open/close and the honest
 * error transitions are testable without a DOM.
 */

import { describe, expect, it } from "bun:test";
import {
  hlsErrorLine,
  hlsTimeoutLine,
  initialViewerState,
  isViewerOpen,
  viewerReducer,
  type ViewerStream,
} from "../../src/client/viewer-state";

const STREAM: ViewerStream = {
  path: "live/2-bob",
  displayName: "Bob",
  hlsUrl: "http://stream.local:8888/live/2-bob/index.m3u8",
};

describe("viewerReducer", () => {
  it("starts closed", () => {
    expect(isViewerOpen(initialViewerState)).toBe(false);
    expect(initialViewerState.error).toBeNull();
  });

  it("opens loading and closes back to the initial state", () => {
    const open = viewerReducer(initialViewerState, { type: "open", stream: STREAM });
    expect(isViewerOpen(open)).toBe(true);
    expect(open.playback).toBe("loading");
    expect(open.stream).toEqual(STREAM);
    expect(viewerReducer(open, { type: "close" })).toEqual(initialViewerState);
  });

  it("moves loading -> ready and clears an old error", () => {
    const open = viewerReducer(initialViewerState, { type: "open", stream: STREAM });
    const errored = viewerReducer(open, { type: "error", message: "boom" });
    const ready = viewerReducer(errored, { type: "ready" });
    expect(ready.playback).toBe("ready");
    expect(ready.error).toBeNull();
  });

  it("keeps an explicit error message instead of a black box", () => {
    const open = viewerReducer(initialViewerState, { type: "open", stream: STREAM });
    const errored = viewerReducer(open, { type: "error", message: hlsErrorLine(STREAM.hlsUrl) });
    expect(errored.playback).toBe("error");
    expect(errored.error).toContain(STREAM.hlsUrl);
  });

  it("ignores late events after closing", () => {
    const closed = viewerReducer(initialViewerState, { type: "error", message: "late" });
    expect(closed).toEqual(initialViewerState);
  });

  it("reopening a stream resets playback", () => {
    const open = viewerReducer(initialViewerState, { type: "open", stream: STREAM });
    const ready = viewerReducer(open, { type: "ready" });
    const again = viewerReducer(ready, { type: "open", stream: { ...STREAM, path: "live/3-c" } });
    expect(again.playback).toBe("loading");
    expect(again.stream?.path).toBe("live/3-c");
  });
});

describe("viewer error lines", () => {
  it("names the URL that failed", () => {
    expect(hlsErrorLine("http://x:8888/live/1-a/index.m3u8")).toContain("http://x:8888/live/1-a/index.m3u8");
  });

  it("admits a browser without HLS support on timeout", () => {
    const line = hlsTimeoutLine("http://x:8888/live/1-a/index.m3u8", 12);
    expect(line).toContain("12s");
    expect(line).toContain("cannot play HLS");
  });
});
