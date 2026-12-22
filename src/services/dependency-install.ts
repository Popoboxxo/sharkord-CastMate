/**
 * ffmpeg/ffprobe lookup and verified self-install into `<dataPath>/bin`.
 *
 * The plugin archive stays binary-free. A download only starts after the admin
 * armed the `dependencyInstall` gate (value `install`), from the configurable
 * URL, and is accepted only when https, SHA-256 and a `-version` test run pass.
 * Files are written atomically (temp + rename) with mode 0755.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FFMPEG_RELEASE = "b6.1.1";
export const INSTALL_GATE_VALUE = "install";

export interface DependencyBuild {
  url: string;
  sha256: string;
  bytes: number;
}

const release = (asset: string): string =>
  `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${asset}`;

export const FFMPEG_BUILDS: Record<string, DependencyBuild> = {
  "linux-x64": { url: release("ffmpeg-linux-x64"), sha256: "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99", bytes: 79826272 },
  "linux-arm64": { url: release("ffmpeg-linux-arm64"), sha256: "6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce", bytes: 51134160 },
  "win32-x64": { url: release("ffmpeg-win32-x64"), sha256: "04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00", bytes: 82797568 },
  "darwin-arm64": { url: release("ffmpeg-darwin-arm64"), sha256: "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584", bytes: 45568216 },
  "darwin-x64": { url: release("ffmpeg-darwin-x64"), sha256: "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894", bytes: 78862176 },
};

export const FFPROBE_BUILDS: Record<string, DependencyBuild> = {
  "linux-x64": { url: release("ffprobe-linux-x64"), sha256: "4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d", bytes: 79665792 },
  "linux-arm64": { url: release("ffprobe-linux-arm64"), sha256: "d17ae9b4c297d48e2521ba14e417bb0537c6ff77c584cdbcd6bb0d8d0307a2e8", bytes: 50994160 },
  "win32-x64": { url: release("ffprobe-win32-x64"), sha256: "3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4", bytes: 82668032 },
  "darwin-arm64": { url: release("ffprobe-darwin-arm64"), sha256: "bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64", bytes: 45528808 },
  "darwin-x64": { url: release("ffprobe-darwin-x64"), sha256: "fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0", bytes: 78780408 },
};

export function hostKey(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`;
}

export function ffmpegBuildForHost(platform: string = process.platform, arch: string = process.arch): DependencyBuild | undefined {
  return FFMPEG_BUILDS[hostKey(platform, arch)];
}

export function ffprobeBuildForHost(platform: string = process.platform, arch: string = process.arch): DependencyBuild | undefined {
  return FFPROBE_BUILDS[hostKey(platform, arch)];
}

export function localFfmpegPath(dataPath: string, platform: string = process.platform): string {
  return join(dataPath, "bin", platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
}

export function localFfprobePath(dataPath: string, platform: string = process.platform): string {
  return join(dataPath, "bin", platform === "win32" ? "ffprobe.exe" : "ffprobe");
}

/** Setting, then the plugin data directory, then PATH. */
export function resolveFfmpegBin(configured: string | undefined, dataPath: string): string {
  const trimmed = String(configured ?? "").trim();
  if (trimmed) return trimmed;
  const local = localFfmpegPath(dataPath);
  if (existsSync(local)) return local;
  return "ffmpeg";
}

export type FfmpegProbe = { ok: true; version: string } | { ok: false; message: string };

export function probeBinary(target: string, args: string[] = ["-version"]): FfmpegProbe {
  try {
    const res = spawnSync(target, args, { encoding: "utf8", timeout: 10_000 });
    if (res.error) return { ok: false, message: res.error.message };
    if (res.status !== 0) return { ok: false, message: `exit code ${res.status ?? "unknown"}` };
    const first = (res.stdout ?? "").split("\n")[0]?.trim() ?? "";
    if (!first) return { ok: false, message: "no version output" };
    return { ok: true, version: first };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function probeFfmpeg(bin: string): FfmpegProbe {
  const result = probeBinary(bin, ["-hide_banner", "-version"]);
  return result.ok ? result : { ok: false, message: `ffmpeg not usable at "${bin}": ${result.message}` };
}

/** The gate setting must contain exactly "install" (case-insensitive, trimmed). */
export function isInstallArmed(value: unknown): boolean {
  return String(value ?? "").trim().toLowerCase() === INSTALL_GATE_VALUE;
}

export function validateSource(url: string, sha256: string): { ok: true; sha256: string; url: string } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(String(url ?? "").trim());
  } catch {
    return { ok: false, message: "download URL is not a valid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: `download URL must use https (got ${parsed.protocol})` };
  }
  const hash = String(sha256 ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, message: "SHA-256 must be 64 hex characters" };
  }
  return { ok: true, sha256: hash, url: parsed.toString() };
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export interface InstallBinaryOptions {
  url: string;
  sha256: string;
  targetPath: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
  probe?: (target: string) => FfmpegProbe;
}

export type InstallBinaryResult =
  | { ok: true; action: "already" | "installed"; path: string; version: string }
  | { ok: false; message: string };

/** Downloads, checks SHA-256, probes the binary and writes it atomically. */
export async function installVerifiedBinary(options: InstallBinaryOptions): Promise<InstallBinaryResult> {
  const check = validateSource(options.url, options.sha256);
  if (!check.ok) return { ok: false, message: check.message };
  const probe = options.probe ?? ((target: string) => probeBinary(target));
  const target = options.targetPath;

  if (existsSync(target)) {
    try {
      if (sha256Hex(readFileSync(target)) === check.sha256) {
        const result = probe(target);
        if (result.ok) return { ok: true, action: "already", path: target, version: result.version };
      }
    } catch {
      // unreadable existing file: replace it
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const maxBytes = options.maxBytes ?? 200 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let data: Uint8Array;
  try {
    const res = await fetchImpl(check.url, { signal: controller.signal });
    if (!res.ok) return { ok: false, message: `download failed: HTTP ${res.status}` };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length === 0) return { ok: false, message: "download was empty" };
    if (buf.length > maxBytes) return { ok: false, message: `download too large (${buf.length} bytes)` };
    data = buf;
  } catch (err) {
    return { ok: false, message: `download failed: ${controller.signal.aborted ? "timed out" : err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }

  const digest = sha256Hex(data);
  if (digest !== check.sha256) {
    return { ok: false, message: `checksum mismatch (got ${digest}, expected ${check.sha256}); nothing written. Update the SHA-256 setting only if you trust the new file.` };
  }

  mkdirSync(join(target, ".."), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${(options.now ?? Date.now)()}`;
  try {
    writeFileSync(tmp, data, { mode: 0o755 });
    if (process.platform !== "win32") chmodSync(tmp, 0o755);
    renameSync(tmp, target);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    return { ok: false, message: `could not write ${target}: ${err instanceof Error ? err.message : String(err)}` };
  }

  const probed = probe(target);
  if (!probed.ok) {
    try {
      unlinkSync(target);
    } catch {
      // leave for inspection
    }
    return { ok: false, message: `downloaded file did not run (${probed.message}); removed again` };
  }
  return { ok: true, action: "installed", path: target, version: probed.version };
}

export interface InstallDependencyOptions {
  dataPath: string;
  /** Overrides the pinned URL setting (defaults to the pinned build for this host). */
  url?: string;
  /** Overrides the pinned SHA-256 setting (defaults to the pinned build for this host). */
  sha256?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  platform?: string;
  arch?: string;
  probe?: (target: string) => FfmpegProbe;
}

export type FfmpegInstallResult = { ok: true; path: string; action: "already" | "installed"; version: string } | { ok: false; message: string };

async function installOne(
  kind: "ffmpeg" | "ffprobe",
  options: InstallDependencyOptions,
): Promise<FfmpegInstallResult> {
  const platform = options.platform ?? process.platform;
  const build = kind === "ffmpeg"
    ? ffmpegBuildForHost(platform, options.arch)
    : ffprobeBuildForHost(platform, options.arch);
  const url = options.url !== undefined ? options.url : build?.url ?? "";
  const sha256 = options.sha256 !== undefined ? options.sha256 : build?.sha256 ?? "";
  const target = kind === "ffmpeg" ? localFfmpegPath(options.dataPath, platform) : localFfprobePath(options.dataPath, platform);
  const result = await installVerifiedBinary({
    url,
    sha256,
    targetPath: target,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    now: options.now,
    probe: options.probe,
  });
  if (!result.ok) return { ok: false, message: `${kind}: ${result.message}` };
  return { ok: true, path: result.path, action: result.action, version: result.version };
}

export function installFfmpeg(options: InstallDependencyOptions): Promise<FfmpegInstallResult> {
  return installOne("ffmpeg", options);
}

export function installFfprobe(options: InstallDependencyOptions): Promise<FfmpegInstallResult> {
  return installOne("ffprobe", options);
}
