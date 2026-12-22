/**
 * Source video codec probe for the CastMate bridge.
 *
 * The bridge forwards the publisher's H.264 bitstream untouched (`-c copy`), so
 * the mediasoup video producer has to declare the profile/level the publisher
 * actually sends. OBS typically sends High 4.x; a router entry that advertises
 * Baseline while the bitstream is High makes browsers drop the video track
 * without an error (black tile). This module probes the MediaMTX reader URL
 * with ffprobe and maps the result to an RFC 6184 `profile-level-id`.
 */
import type { MediaMtxConfig } from "../types";
import { errorMessage } from "../utils/error";

export type ProbedVideo = {
  profile?: string;
  level?: string | number;
};

/** Baseline 3.1 — what the transcode fallback produces. */
export const BASELINE_31_PROFILE_LEVEL_ID = "42e01f";

const PROFILE_IDC_BY_NAME: Record<string, number> = {
  "constrained baseline": 0x42,
  "baseline": 0x42,
  "main": 0x4d,
  "extended": 0x58,
  "high": 0x64,
  "high 10": 0x6e,
  "high 4:2:2": 0x7a,
  "high 4:4:4": 0xf4,
  "high 4:4:4 predictive": 0xf4,
};

const constraintFlagsFor = (profileName: string): number => {
  const normalized = profileName.trim().toLowerCase();
  return normalized === "constrained baseline" || normalized === "baseline" ? 0xe0 : 0x00;
};

export const normalizeLevelIdc = (level: string | number | undefined | null): number | null => {
  if (level === undefined || level === null) return null;
  if (typeof level === "number") {
    if (!Number.isFinite(level) || level <= 0) return null;
    return Number.isInteger(level) && level >= 10 ? Math.round(level) : Math.round(level * 10);
  }
  const text = level.trim().toLowerCase().replace(/^level\s*/, "");
  if (!text) return null;
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const numeric = Number.parseFloat(text);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Number.isInteger(numeric) && numeric >= 10 ? Math.round(numeric) : Math.round(numeric * 10);
};

/** Build the 3-byte hex `profile-level-id`, or null when it cannot be derived. */
export const profileLevelId = (
  profile: string | undefined | null,
  level: string | number | undefined | null
): string | null => {
  const normalizedProfile = (profile ?? "").trim().toLowerCase();
  const profileIdc = PROFILE_IDC_BY_NAME[normalizedProfile];
  const levelIdc = normalizeLevelIdc(level);
  if (profileIdc === undefined || levelIdc === null) return null;
  const flags = constraintFlagsFor(normalizedProfile);
  return `${profileIdc.toString(16).padStart(2, "0")}${flags.toString(16).padStart(2, "0")}${levelIdc
    .toString(16)
    .padStart(2, "0")}`;
};

const parseProfileLevelId = (value: unknown): { profileIdc: number; levelIdc: number } | null => {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(hex)) return null;
  return {
    profileIdc: Number.parseInt(hex.slice(0, 2), 16),
    levelIdc: Number.parseInt(hex.slice(4, 6), 16),
  };
};

/** Same profile and level; constraint flags are ignored. */
export const profileLevelIdsMatch = (a: unknown, b: unknown): boolean => {
  const parsedA = parseProfileLevelId(a);
  const parsedB = parseProfileLevelId(b);
  if (!parsedA || !parsedB) return false;
  return parsedA.profileIdc === parsedB.profileIdc && parsedA.levelIdc === parsedB.levelIdc;
};

export const buildProbeArgs = (ffprobePath: string, sourceUrl: string, protocol: "rtsp" | "rtmp"): string[] => {
  const args = [ffprobePath, "-v", "error"];
  if (protocol === "rtsp") args.push("-rtsp_transport", "tcp");
  args.push(
    "-select_streams", "v:0",
    "-show_entries", "stream=profile,level",
    "-of", "json",
    sourceUrl
  );
  return args;
};

export const parseProbeOutput = (stdout: string): ProbedVideo | null => {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const streams = (data as Record<string, unknown>)["streams"];
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const first = streams[0];
  if (!first || typeof first !== "object") return null;
  const stream = first as Record<string, unknown>;
  const profile = typeof stream["profile"] === "string" ? stream["profile"] : undefined;
  const level =
    typeof stream["level"] === "string" || typeof stream["level"] === "number"
      ? (stream["level"] as string | number)
      : undefined;
  if (!profile && level === undefined) return null;
  return { profile, level };
};

/** Resolve the ffprobe binary: explicit path, sibling of ffmpeg, then PATH. */
export const resolveFfprobePath = (ffmpegPath?: string, ffprobePath?: string): string => {
  if (ffprobePath && ffprobePath.trim()) return ffprobePath.trim();
  const fromEnv = process.env["FFPROBE_PATH"];
  if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
  if (ffmpegPath && ffmpegPath.includes("/")) {
    const dir = ffmpegPath.slice(0, ffmpegPath.lastIndexOf("/"));
    const sibling = `${dir}/${process.platform === "win32" ? "ffprobe.exe" : "ffprobe"}`;
    if (Bun.file(sibling).size > 0) return sibling;
  }
  return Bun.which("ffprobe") ?? "ffprobe";
};

/**
 * Probe the publisher's video stream. Never throws: a missing ffprobe, a
 * timeout or garbage output return null so the bridge can still start with the
 * router's default declaration.
 */
export const probeSourceVideo = async (options: {
  sourceUrl: string;
  protocol: "rtsp" | "rtmp";
  ffprobePath: string;
  timeoutMs?: number;
  loggers?: { debug?: (message: string) => void };
}): Promise<ProbedVideo | null> => {
  const { sourceUrl, protocol, ffprobePath, timeoutMs = 5000, loggers } = options;
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  try {
    proc = Bun.spawn({
      cmd: buildProbeArgs(ffprobePath, sourceUrl, protocol),
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const timer = setTimeout(() => {
      try { proc?.kill("SIGTERM"); } catch { /* */ }
    }, timeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
      new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (exitCode !== 0) {
      loggers?.debug?.(`[sharkord-castmate] ffprobe failed (exit ${exitCode}): ${stderr.trim().slice(0, 300)}`);
      return null;
    }
    const parsed = parseProbeOutput(stdout);
    if (!parsed) loggers?.debug?.(`[sharkord-castmate] ffprobe returned no video profile: ${stdout.trim().slice(0, 300)}`);
    return parsed;
  } catch (err) {
    try { proc?.kill("SIGTERM"); } catch { /* */ }
    loggers?.debug?.(`[sharkord-castmate] ffprobe could not run: ${errorMessage(err)}`);
    return null;
  }
};

/** Build the MediaMTX reader URL the bridge (and the probe) pulls from. */
export const buildReaderUrl = (
  mediaMtx: MediaMtxConfig & { apiHost?: string; rtspPort?: number },
  path: string,
  protocol: "rtsp" | "rtmp"
): string => {
  const sourceHost = mediaMtx.apiHost ?? mediaMtx.publishHost;
  return protocol === "rtsp"
    ? `rtsp://${sourceHost}:${mediaMtx.rtspPort ?? 8554}/${path}`
    : `rtmp://${sourceHost}:${mediaMtx.rtmpPort}/${path}`;
};
