/**
 * ffmpeg lookup and self-provisioning into the plugin data directory.
 *
 * The plugin archive stays binary-free: when no usable ffmpeg is found (setting,
 * data directory, PATH) a pinned static build is fetched, checked against its
 * pinned sha256 and byte length, and written atomically (temp file + rename).
 * A failed download never leaves a partial binary behind.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

export const FFMPEG_RELEASE = "b6.1.1";

export interface FfmpegBuild {
  /** Asset file name in the release. */
  asset: string;
  /** sha256 of the compressed asset. */
  gzSha256: string;
  /** Compressed byte length. */
  gzBytes: number;
  /** Uncompressed binary byte length. */
  bytes: number;
}

export const FFMPEG_BUILDS: Record<string, FfmpegBuild> = {
  "linux-x64": { asset: "ffmpeg-linux-x64.gz", gzSha256: "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa", gzBytes: 29354986, bytes: 79826272 },
  "linux-arm64": { asset: "ffmpeg-linux-arm64.gz", gzSha256: "754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0", gzBytes: 25568691, bytes: 51134160 },
  "win32-x64": { asset: "ffmpeg-win32-x64.gz", gzSha256: "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77", gzBytes: 29581307, bytes: 82797568 },
  "darwin-arm64": { asset: "ffmpeg-darwin-arm64.gz", gzSha256: "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa", gzBytes: 19246198, bytes: 45568216 },
  "darwin-x64": { asset: "ffmpeg-darwin-x64.gz", gzSha256: "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106", gzBytes: 25296431, bytes: 78862176 },
};

export const FFPROBE_BUILDS: Record<string, FfmpegBuild> = {
  "linux-x64": { asset: "ffprobe-linux-x64.gz", gzSha256: "25d9b6ccb05e3d9de9e04e31e2506d8dd7f9f0418981965ac6df12e8d3afd067", gzBytes: 29276839, bytes: 79665792 },
  "linux-arm64": { asset: "ffprobe-linux-arm64.gz", gzSha256: "2ab6aba60ee84412dff9188720703376cb4e7aaf7e0b5e43aa8249f2acae5bf8", gzBytes: 25493573, bytes: 50994160 },
  "win32-x64": { asset: "ffprobe-win32-x64.gz", gzSha256: "f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d", gzBytes: 29521644, bytes: 82668032 },
  "darwin-arm64": { asset: "ffprobe-darwin-arm64.gz", gzSha256: "d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be", gzBytes: 19207077, bytes: 45528808 },
  "darwin-x64": { asset: "ffprobe-darwin-x64.gz", gzSha256: "d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186", gzBytes: 25239438, bytes: 78780408 },
};

export function localFfprobePath(dataPath: string, platform: string = process.platform): string {
  return join(dataPath, platform === "win32" ? "ffprobe.exe" : "ffprobe");
}

export function hostKey(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`;
}

export function ffmpegBuildForHost(
  platform: string = process.platform,
  arch: string = process.arch,
): FfmpegBuild | undefined {
  return FFMPEG_BUILDS[hostKey(platform, arch)];
}

export function localFfmpegPath(dataPath: string, platform: string = process.platform): string {
  return join(dataPath, platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
}

/** Setting, then the plugin data directory, then PATH. */
export function resolveFfmpegBin(configured: string | undefined, dataPath: string): string {
  const trimmed = String(configured ?? "").trim();
  if (trimmed && trimmed !== "ffmpeg") return trimmed;
  const local = localFfmpegPath(dataPath);
  if (existsSync(local)) return local;
  return "ffmpeg";
}

export type FfmpegProbe = { ok: true; version: string } | { ok: false; message: string };

export function probeFfmpeg(bin: string): FfmpegProbe {
  try {
    const result = spawnSync(bin, ["-hide_banner", "-version"], { encoding: "utf8", timeout: 10_000 });
    if (result.error) {
      return { ok: false, message: `ffmpeg not found at "${bin}": ${result.error.message}` };
    }
    if (result.status !== 0) {
      return { ok: false, message: `"${bin}" exited with code ${result.status ?? "unknown"}` };
    }
    const first = (result.stdout ?? "").split("\n")[0]?.trim() ?? "";
    return { ok: true, version: first };
  } catch (err) {
    return { ok: false, message: `ffmpeg check failed for "${bin}": ${err instanceof Error ? err.message : String(err)}` };
  }
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export type FfmpegInstallResult = { ok: true; path: string } | { ok: false; message: string };

export interface InstallFfmpegOptions {
  dataPath: string;
  fetchImpl?: typeof fetch;
  /** Timeout per attempt. */
  timeoutMs?: number;
  /** Retries only network failures (not size/hash mismatches). */
  attempts?: number;
  platform?: string;
  arch?: string;
  /** Test hook: fixes the expected build. */
  build?: FfmpegBuild;
  buildUrl?: string;
  now?: () => number;
  onLog?: (message: string) => void;
}

export function ffmpegBuildUrl(build: FfmpegBuild): string {
  return `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${build.asset}`;
}

/**
 * Downloads and verifies ffmpeg unless a usable local copy exists. Returns the
 * binary path on success; never throws.
 */
export async function installFfmpeg(options: InstallFfmpegOptions): Promise<FfmpegInstallResult> {
  const {
    dataPath,
    fetchImpl = fetch,
    timeoutMs = 10 * 60_000,
    attempts = 3,
    platform = process.platform,
    arch = process.arch,
    onLog = () => {},
  } = options;
  const build = options.build ?? buildFor(platform, arch);
  if (!build) {
    return {
      ok: false,
      message: `No pinned ffmpeg build for ${hostKey(platform, arch)}. Put a static ffmpeg at ${localFfmpegPath(dataPath, platform)} or set the ffmpeg path setting.`,
    };
  }
  const target = localFfmpegPath(dataPath, platform);
  if (existsSync(target) && probeFfmpeg(target).ok) {
    return { ok: true, path: target };
  }

  const url = options.buildUrl ?? ffmpegBuildUrl(build);
  let lastError = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let compressed: Uint8Array;
    try {
      onLog(`ffmpeg download attempt ${attempt}/${attempts} (${Math.round(build.gzBytes / 1048576)} MB): ${url}`);
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        lastError = `download failed: HTTP ${res.status}`;
        // A missing asset or bad response is not fixed by retrying.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) break;
        continue;
      }
      compressed = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      lastError = `download failed: ${controller.signal.aborted ? "timed out" : err instanceof Error ? err.message : String(err)}`;
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (compressed.length !== build.gzBytes) {
      return { ok: false, message: `ffmpeg download size mismatch (${compressed.length} bytes, expected ${build.gzBytes}); discarded.` };
    }
    const digest = sha256Hex(compressed);
    if (digest !== build.gzSha256) {
      return { ok: false, message: `ffmpeg download checksum mismatch (got ${digest}); discarded.` };
    }

    let binary: Uint8Array;
    try {
      binary = new Uint8Array(gunzipSync(compressed));
    } catch (err) {
      return { ok: false, message: `ffmpeg download could not be unpacked: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (binary.length !== build.bytes) {
      return { ok: false, message: `ffmpeg unpacked size mismatch (${binary.length} bytes, expected ${build.bytes}); discarded.` };
    }

    const tmp = `${target}.tmp-${process.pid}-${(options.now ?? Date.now)()}`;
    try {
      mkdirSync(dataPath, { recursive: true });
      writeFileSync(tmp, binary, { mode: 0o755 });
      if (platform !== "win32") chmodSync(tmp, 0o755);
      renameSync(tmp, target);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        // nothing to clean up
      }
      return { ok: false, message: `ffmpeg could not be written to ${target}: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!probeFfmpeg(target).ok) {
      return { ok: false, message: `ffmpeg was written to ${target} but does not run on this host.` };
    }
    onLog(`ffmpeg ready: ${target}`);
    return { ok: true, path: target };
  }
  return { ok: false, message: `ffmpeg download failed after ${attempts} attempt(s): ${lastError || "unknown error"}` };
}

function buildFor(platform: string, arch: string): FfmpegBuild | undefined {
  return FFMPEG_BUILDS[hostKey(platform, arch)];
}

export interface InstallFfprobeOptions {
  dataPath: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  platform?: string;
  arch?: string;
  build?: FfmpegBuild;
  buildUrl?: string;
  now?: () => number;
  onLog?: (message: string) => void;
}

/**
 * Installs the matching ffprobe next to ffmpeg (the codec probe reads the
 * publisher's profile through it). Best effort: a failure is logged and the
 * stream still starts in transcode mode.
 */
export async function installFfprobe(options: InstallFfprobeOptions): Promise<FfmpegInstallResult> {
  const {
    dataPath,
    fetchImpl = fetch,
    timeoutMs = 5 * 60_000,
    platform = process.platform,
    arch = process.arch,
    onLog = () => {},
  } = options;
  const build = options.build ?? FFPROBE_BUILDS[hostKey(platform, arch)];
  if (!build) return { ok: false, message: `No pinned ffprobe build for ${hostKey(platform, arch)}.` };
  const target = localFfprobePath(dataPath, platform);
  if (existsSync(target)) return { ok: true, path: target };
  const url = options.buildUrl ?? ffmpegBuildUrl(build);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return { ok: false, message: `ffprobe download failed: HTTP ${res.status}` };
    const compressed = new Uint8Array(await res.arrayBuffer());
    if (compressed.length !== build.gzBytes) {
      return { ok: false, message: `ffprobe download size mismatch (${compressed.length} bytes, expected ${build.gzBytes}); discarded.` };
    }
    if (sha256Hex(compressed) !== build.gzSha256) {
      return { ok: false, message: "ffprobe download checksum mismatch; discarded." };
    }
    const binary = new Uint8Array(gunzipSync(compressed));
    if (binary.length !== build.bytes) {
      return { ok: false, message: `ffprobe unpacked size mismatch (${binary.length} bytes, expected ${build.bytes}); discarded.` };
    }
    const tmp = `${target}.tmp-${process.pid}-${(options.now ?? Date.now)()}`;
    mkdirSync(dataPath, { recursive: true });
    writeFileSync(tmp, binary, { mode: 0o755 });
    if (platform !== "win32") chmodSync(tmp, 0o755);
    renameSync(tmp, target);
    onLog(`ffprobe ready: ${target}`);
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, message: `ffprobe download failed: ${controller.signal.aborted ? "timed out" : err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }
}
