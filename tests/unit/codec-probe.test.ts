/**
 * Codec probe and video codec selection for the bridge.
 *
 * The bridge copies H.264, so the producer must declare the publisher's real
 * profile/level. A declaration that contradicts the bitstream makes browsers
 * drop the video track without an error (black tile).
 */
import { describe, expect, it } from "bun:test";
import {
  BASELINE_31_PROFILE_LEVEL_ID,
  buildProbeArgs,
  buildReaderUrl,
  parseProbeOutput,
  profileLevelId,
  profileLevelIdsMatch,
} from "../../src/services/codec-probe";
import { buildFfmpegArgs } from "../../src/services/bridge";
import { selectVideoCodec } from "../../src/services/stream-manager";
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
  audioPort: 40000,
  videoPayloadType: 102,
  audioPayloadType: 111,
};

const h264 = (profileLevelIdValue: string, payloadType: number) => ({
  mimeType: "video/H264",
  preferredPayloadType: payloadType,
  clockRate: 90000,
  parameters: { "packetization-mode": 1, "profile-level-id": profileLevelIdValue },
});

const capsWith = (...entries: ReturnType<typeof h264>[]) => ({ codecs: entries });

describe("profileLevelId", () => {
  it("maps ffprobe profile names to RFC 6184 ids", () => {
    expect(profileLevelId("High", 40)).toBe("640028");
    expect(profileLevelId("Baseline", 31)).toBe("42e01f");
    expect(profileLevelId("Constrained Baseline", 31)).toBe("42e01f");
    expect(profileLevelId("Main", "4.1")).toBe("4d0029");
  });

  it("returns null instead of a guessed id for unknown input", () => {
    expect(profileLevelId("Weird", 40)).toBeNull();
    expect(profileLevelId("High", undefined)).toBeNull();
  });

  it("matches profile+level and ignores constraint flags", () => {
    expect(profileLevelIdsMatch("42c01f", "42e01f")).toBe(true);
    expect(profileLevelIdsMatch("640028", "42e01f")).toBe(false);
    expect(profileLevelIdsMatch(undefined, "42e01f")).toBe(false);
  });
});

describe("parseProbeOutput", () => {
  it("reads profile and level from ffprobe JSON", () => {
    const out = JSON.stringify({ streams: [{ profile: "High", level: 40 }] });
    expect(parseProbeOutput(out)).toEqual({ profile: "High", level: 40 });
  });

  it("returns null for unusable output", () => {
    expect(parseProbeOutput("not json")).toBeNull();
    expect(parseProbeOutput(JSON.stringify({ streams: [] }))).toBeNull();
  });
});

describe("selectVideoCodec", () => {
  it("copies when the router offers the publisher's exact profile/level", () => {
    const caps = capsWith(h264("42e01f", 102), h264("640028", 103));
    const result = selectVideoCodec(caps, { profile: "High", level: 40 });

    expect(result.transcode).toBe(false);
    expect(result.codec.payloadType).toBe(103);
    expect(result.warning).toBeUndefined();
  });

  it("falls back to transcoding when the publisher profile is not offered", () => {
    const caps = capsWith(h264(BASELINE_31_PROFILE_LEVEL_ID, 102));
    const result = selectVideoCodec(caps, { profile: "High", level: 40 });

    expect(result.transcode).toBe(true);
    expect(result.codec.payloadType).toBe(102);
    expect(result.warning).toContain("transcoding");
  });

  it("warns but keeps the first entry when the probe failed", () => {
    const caps = capsWith(h264("42e01f", 102), h264("640028", 103));
    const result = selectVideoCodec(caps, null);

    expect(result.transcode).toBe(false);
    expect(result.codec.payloadType).toBe(102);
    expect(result.warning).toContain("could not probe");
  });

  it("keeps the default codec when the router lists no H.264 entry", () => {
    const result = selectVideoCodec({ codecs: [] }, { profile: "High", level: 40 });
    expect(result.transcode).toBe(false);
    expect(result.codec.payloadType).toBe(102);
  });
});

describe("bridge args — transcode fallback and RTMP", () => {
  it("transcodes video to libx264 baseline when requested", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-a", targets, videoTranscode: true });
    expect(args).toContain("libx264");
    expect(args).toContain("-profile:v");
    expect(args[args.indexOf("-profile:v") + 1]).toBe("baseline");
    expect(args).not.toContain("copy");
  });

  it("keeps -c copy by default", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-a", targets });
    expect(args[args.indexOf("-c") + 1]).toBe("copy");
  });

  it("does not pass the RTSP-only transport flag to an RTMP input", () => {
    const args = buildFfmpegArgs({ mediaMtx, path: "live/1-a", targets, protocol: "rtmp" });
    expect(args).not.toContain("-rtsp_transport");
    expect(args).toContain("rtmp://stream.example.com:1935/live/1-a");
  });
});

describe("probe helpers", () => {
  it("builds the reader URL the same way the bridge does", () => {
    expect(buildReaderUrl(mediaMtx, "live/1-a", "rtsp")).toBe("rtsp://stream.example.com:8554/live/1-a");
    expect(buildReaderUrl({ ...mediaMtx, apiHost: "mediamtx" }, "live/1-a", "rtsp")).toBe("rtsp://mediamtx:8554/live/1-a");
  });

  it("uses tcp transport for RTSP probes only", () => {
    expect(buildProbeArgs("ffprobe", "rtsp://h:8554/p", "rtsp")).toContain("-rtsp_transport");
    expect(buildProbeArgs("ffprobe", "rtmp://h:1935/p", "rtmp")).not.toContain("-rtsp_transport");
  });
});
