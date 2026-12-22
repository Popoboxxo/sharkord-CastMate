/**
 * ffmpeg bridge: the command line is built as data and asserted exactly.
 * No process is started in these tests.
 */

import { describe, expect, it } from "bun:test";
import { buildFfmpegArgs, spawnBridge, type SpawnFn } from "../../src/services/bridge";
import type { MediaMtxConfig } from "../../src/types";

const mediaMtx: MediaMtxConfig = {
  apiUrl: "http://127.0.0.1:9997",
  publishHost: "stream.example.com",
  rtmpPort: 1935,
  srtPort: 8890,
};

const targets = {
  host: "127.0.0.1",
  videoPort: 40000,
  audioPort: 40001,
  videoPayloadType: 102,
  audioPayloadType: 111,
};

describe("buildFfmpegArgs", () => {
  it("copies video and transcodes audio to opus", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-alice", targets });
    expect(args).toEqual([
      "-hide_banner",
      "-loglevel", "warning",
      "-nostdin",
      "-rtsp_transport", "tcp",
      "-i", "rtsp://stream.example.com:8554/live/1-alice",
      "-c", "copy",
      "-an",
      "-f", "rtp",
      "-payload_type", "102",
      "-ssrc", "22222222",
      "rtp://127.0.0.1:40000?pkt_size=1200",
      "-map", "0:a:0",
      // MediaMTX carries AAC, the router advertises opus: copy would send AAC
      // payloads under an opus declaration, which plays as silence.
      "-c:a", "libopus",
      "-b:a", "96k",
      "-ar", "48000",
      "-ac", "2",
      "-vn",
      "-f", "rtp",
      "-payload_type", "111",
      "-ssrc", "11111111",
      "rtp://127.0.0.1:40000?pkt_size=1200",
    ]);
  });

  it("never re-encodes video (video stays -c copy)", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/2-bob", targets });
    const copyIndex = args.indexOf("-c");
    expect(args[copyIndex + 1]).toBe("copy");
    expect(args).not.toContain("libx264");
    expect(args).not.toContain("-preset");
  });

  it("sends both streams to the transport's single RTP port, told apart by SSRC", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "p", targets });
    const urls = args.filter((a) => a.startsWith("rtp://"));
    // One plain transport listens on one port; a second port would be a socket
    // nobody reads (the audio was silent for exactly that reason).
    expect(urls).toEqual([
      "rtp://127.0.0.1:40000?pkt_size=1200",
      "rtp://127.0.0.1:40000?pkt_size=1200",
    ]);
    // ffmpeg must use the SSRCs mediasoup knows, or the packets land on a
    // producer that never matches them - the black-tile bug.
    expect(args).toContain("22222222");
    expect(args).toContain("11111111");
  });

  it("can pull over RTMP instead", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-alice", targets, protocol: "rtmp" });
    expect(args).toContain("rtmp://stream.example.com:1935/live/1-alice");
  });

  it("uses apiHost for the source when set (plugin -> MediaMTX, not OBS -> host)", () => {
    const args = buildFfmpegArgs({
      mediaMtx: { ...mediaMtx, apiHost: "mediamtx", rtspPort: 8554 },
      path: "live/1-alice",
      targets,
    });
    expect(args).toContain("rtsp://mediamtx:8554/live/1-alice");
  });
});

describe("spawnBridge", () => {
  function fakeSpawn(): { calls: string[][]; spawn: SpawnFn } {
    const calls: string[][] = [];
    const spawn: SpawnFn = (cmd) => {
      calls.push(cmd);
      return {
        pid: 4242,
        kill: () => {},
        exited: Promise.resolve(0),
        stderr: null,
      };
    };
    return { calls, spawn };
  }

  it("spawns the configured binary with the built args", () => {
    const { calls, spawn } = fakeSpawn();
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-a", targets });
    const result = spawnBridge(spawn, "/usr/bin/ffmpeg", args);
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]![0]).toBe("/usr/bin/ffmpeg");
    expect(calls[0]!.slice(1)).toEqual(args);
  });

  it("returns an error string instead of throwing when the binary is missing", () => {
    const spawn: SpawnFn = () => {
      throw new Error("ENOENT: ffmpeg not found");
    };
    const result = spawnBridge(spawn, "ffmpeg", []);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("ENOENT");
  });

  it("stop kills the process and resolves the exit code", async () => {
    const { spawn } = fakeSpawn();
    const result = spawnBridge(spawn, "ffmpeg", []);
    if (!result.ok) throw new Error("expected a handle");
    expect(await result.handle.stop()).toBe(0);
  });
});
