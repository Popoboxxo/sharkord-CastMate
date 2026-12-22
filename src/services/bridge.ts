/**
 * ffmpeg bridge (S2).
 *
 * Takes the publisher's stream from MediaMTX (`-c copy`, no re-encode) and
 * writes it as RTP to the mediasoup PlainTransport the plugin created on the
 * channel router. Two outputs: video to one port, audio (opus) to the next.
 *
 * The command line is built here as pure data so tests can assert it exactly;
 * nothing in this module starts a process by itself except `spawnBridge`,
 * which receives the spawn function from the caller.
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import type { MediaMtxConfig } from "../types";
import { errorMessage } from "../utils/error";
import { buildReaderUrl } from "./codec-probe";

/** MediaMtxConfig as the bridge needs it: the plugin also knows the API host. */
export type BridgeMediaMtx = MediaMtxConfig & {
  /** Host the plugin reaches MediaMTX at (not the OBS publish host). */
  apiHost?: string;
  rtspPort?: number;
};

/** Where the RTP goes: the PlainTransport's local ports on the host. */
export interface RtpTargets {
  /** Host address mediasoup listens on (from ctx.voice.getListenInfo()). */
  host: string;
  /** Port for the video track's RTP. */
  videoPort: number;
  /**
   * Port for the audio track's RTP. Same as `videoPort` in practice: one plain
   * transport listens on one port and demultiplexes by SSRC.
   */
  audioPort: number;
  /** SSRC mediasoup expects for the video producer (ffmpeg must use it). */
  videoSsrc?: number;
  /** SSRC mediasoup expects for the audio producer. */
  audioSsrc?: number;
  /** Payload type mediasoup announced for the video producer. */
  videoPayloadType: number;
  /** Payload type mediasoup announced for the audio producer. */
  audioPayloadType: number;
}

export interface BridgeOptions {
  mediaMtx: BridgeMediaMtx;
  path: string;
  targets: RtpTargets;
  /** ffmpeg binary; defaults to "ffmpeg" (a setting overrides it). */
  ffmpegPath?: string;
  /** Read from RTSP (default) or pull through RTMP. */
  protocol?: "rtsp" | "rtmp";
  /**
   * Re-encode video with libx264 Baseline instead of copying it. Used when the
   * publisher's H.264 profile does not match any codec the channel router
   * offers (a declared mismatch makes browsers drop the track silently).
   */
  videoTranscode?: boolean;
  /** Video bitrate for the transcode fallback; ignored in copy mode. */
  videoBitrate?: string;
  /** SDP files ffmpeg writes; under ctx.dataPath. */
  sdpPath?: string;
}

/**
 * Builds the ffmpeg argument vector.
 *
 * - input: MediaMTX's own reader endpoint for the path
 *   (rtsp://host:8554/<path> or rtmp://host:1935/<path>)
 * - `-c copy`: no transcoding, H.264/Opus stay as they came from OBS
 * - video: payload type from mediasoup, RTP to videoPort
 * - audio: opus, 48 kHz stereo, payload type from mediasoup, RTP to audioPort
 * - `-f tee` would need both muxers; two `-map`+output pairs are simpler and
 *   supported by every ffmpeg 4+ build.
 */
export function buildFfmpegArgs(options: BridgeOptions): string[] {
  const { mediaMtx, path, targets } = options;
  const protocol = options.protocol ?? "rtsp";
  const hostPort = buildReaderUrl(mediaMtx, path, protocol);

  const videoCodecArgs = options.videoTranscode
    ? [
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-tune", "zerolatency",
        "-profile:v", "baseline",
        "-pix_fmt", "yuv420p",
        "-b:v", options.videoBitrate ?? "4000k",
        "-maxrate", options.videoBitrate ?? "4000k",
        "-bufsize", "2M",
        "-g", "50",
      ]
    : ["-c", "copy"];

  const args = [
    "-hide_banner",
    "-loglevel", "warning",
    "-nostdin",
    // -rtsp_transport is an RTSP demuxer option; rtmp inputs reject it.
    ...(protocol === "rtsp" ? ["-rtsp_transport", "tcp"] : []),
    "-i", hostPort,
    ...videoCodecArgs,
    "-an",
    "-f", "rtp",
    "-payload_type", String(targets.videoPayloadType),
    "-ssrc", String(targets.videoSsrc ?? 22222222),
    `rtp://${targets.host}:${targets.videoPort}?pkt_size=1200`,
  ];

  // Audio: the channel router advertises opus, MediaMTX carries whatever OBS
  // sent (AAC in practice). Copying it produced RTP labelled opus with AAC
  // payloads - the video played, the sound was silence. So: transcode.
  //
  // Both streams go to the SAME port as the video: one plain transport with
  // rtcpMux listens on a single RTP port and demultiplexes by SSRC. The old
  // port+1 was a socket nobody read, and the -ssrc keeps ffmpeg from inventing
  // an SSRC that mediasoup cannot map to the producer (that black-tile bug).
  args.push(
    "-map", "0:a:0",
    "-c:a", "libopus",
    "-b:a", "96k",
    "-ar", "48000",
    "-ac", "2",
    "-vn",
    "-f", "rtp",
    "-payload_type", String(targets.audioPayloadType),
    "-ssrc", String(targets.audioSsrc ?? 11111111),
    `rtp://${targets.host}:${targets.videoPort}?pkt_size=1200`,
  );

  return args;
}

/** Minimal spawn signature (Bun.spawn / child_process.spawn both fit). */
export type SpawnFn = (
  cmd: string[],
  options: { stdin: "ignore"; stdout: "ignore"; stderr: "pipe" },
) => {
  pid: number;
  kill: (signal?: number | string) => void;
  exited: Promise<number>;
  stderr?: ReadableStream<Uint8Array> | null;
};

export interface BridgeHandle {
  pid: number;
  /** Terminates ffmpeg; resolves with its exit code once it is gone. */
  stop: () => Promise<number>;
  /** Resolves with the exit code if ffmpeg dies on its own. */
  exited: Promise<number>;
}

/**
 * Starts ffmpeg with the built args. Never throws for a missing binary:
 * the caller gets an error string and the stream start is reported as failed
 * instead of crashing the plugin (CMATE-026).
 */
export function spawnBridge(
  spawn: SpawnFn,
  ffmpegPath: string,
  args: string[],
): { ok: true; handle: BridgeHandle } | { ok: false; error: string } {
  try {
    const child = spawn([ffmpegPath, ...args], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    return {
      ok: true,
      handle: {
        pid: child.pid,
        stop: async () => {
          try {
            child.kill("SIGTERM");
          } catch {
            // already gone
          }
          return child.exited;
        },
        exited: child.exited,
      },
    };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
