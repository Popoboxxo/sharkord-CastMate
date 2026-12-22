/**
 * S2 actions and commands: the glue between the host context, the stream
 * manager and the registry, kept free of SDK value imports so it is testable.
 *
 * - actions (called by the client slots via executePluginAction):
 *     status  -> StatusSnapshot for the caller (never a secret)
 *     start   -> start a bridge for the caller's path
 *     stop    -> stop the caller's own stream
 *     paths   -> the caller's RTMP/SRT publish URLs (no secret)
 * - commands: castmate-watch, castmate-stop
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import { displayPath, rtmpUrl, srtUrl, whipUrl } from "../services/paths";
import { errorMessage } from "../utils/error";
import { isAllowedByRoles } from "../services/roles";
import { buildHlsUrl, DEFAULT_HLS_PORT } from "../services/viewer";
import { DEFAULT_QUALITY, QUALITY_PRESETS, normalizeQuality } from "../services/quality";
import { probeFfmpeg } from "../services/dependency-install";
import type { Logger, StreamManager } from "../services/stream-manager";
import type { MediaMtxConfig, StatusSnapshot } from "../types";

/** One line for a caught error: message only, never a stack or payload. */
function describe(err: unknown): string {
  return errorMessage(err);
}

/** Everything the actions need, injected so tests skip the host. */
export interface ActionDeps {
  /** Resolved ffmpeg binary (preflight before allocating a stream). */
  ffmpegPath?: () => string;
  manager: StreamManager;
  mediaMtx: MediaMtxConfig;
  /** Current channel of a user (voice state); undefined when not in voice. */
  channelIdForUser: (userId: number) => Promise<number | undefined>;
  /** The user's registered path, if any. */
  pathForUser: (userId: number) => Promise<string | undefined>;
  /** Display name for the Streams page. */
  displayName: (userId: number) => Promise<string>;
  /** MediaMTX reachability, never throws. */
  isMediaMtxReachable: () => Promise<boolean>;
  /**
   * True when MediaMTX currently has a publisher on that path.
   *
   * Optional so the older mocks keep working; without it the status can only
   * report "offline", never invent "ingest".
   */
  isPathReady?: (path: string) => Promise<boolean>;
  /** Plugin logger; optional so tests can omit it. */
  logger?: Logger;
  /** Role ids of a user, for the role restriction (empty = unrestricted). */
  roleIds?: (userId: number) => Promise<number[]>;
  /** `allowedRoleIds` from the settings; empty means everyone may see. */
  allowedRoleIds?: () => string[];
  /** Caller's quality preset (castmate-quality), undefined = default. */
  quality?: (userId: number) => Promise<string | undefined>;
  /** Caller's stream log (newest first). */
  log?: (userId: number) => Array<{ at: number; message: string; isError: boolean; count: number }>;
  /** Active cooldown reason for the caller, if any. */
  blocked?: (userId: number) => string | undefined;
  /** Bitrate ceiling in kbps; 0 = no limit. */
  maxBitrateKbps?: () => number;
  /** Share Screen permission check (server + channel) for streaming. */
  canShareScreen?: (userId: number, channelId: number) => Promise<boolean>;
}

/** Public HLS base for the viewer: hlsHost over publishHost, default 8888. */
export function viewerBase(mediaMtx: MediaMtxConfig): { host: string; port: number } {
  return {
    host: mediaMtx.hlsHost ?? mediaMtx.publishHost,
    port: mediaMtx.hlsPort ?? DEFAULT_HLS_PORT,
  };
}

/** HLS playlist URL of one path, or undefined instead of throwing. */
export function hlsUrlFor(mediaMtx: MediaMtxConfig, path: string): string | undefined {
  const base = viewerBase(mediaMtx);
  try {
    return buildHlsUrl({ host: base.host, port: base.port, path });
  } catch {
    return undefined;
  }
}

/**
 * Answers whether the channel has a live voice runtime.
 *
 * The host only knows that at call time: a channel can be joined without any
 * runtime, and `ctx.voice.getState` throws "Voice runtime not found for
 * channel ID N" in exactly that case. Probing it here keeps the failure a
 * state in the answer instead of an error in the log.
 */
function voiceRuntimeOpen(deps: ActionDeps, channelId: number): boolean {
  try {
    deps.manager.voiceState(channelId);
    return true;
  } catch (err) {
    deps.logger?.debug(`[sharkord-castmate] no voice runtime for channel ${channelId}: ${describe(err)}`);
    return false;
  }
}

/** status action: everything the three slots render, no secret inside. */
export async function buildStatus(deps: ActionDeps, userId: number): Promise<StatusSnapshot> {
  const channelId = await deps.channelIdForUser(userId);
  const path = await deps.pathForUser(userId);
  const registry = deps.manager.registry;
  const reachable = await deps.isMediaMtxReachable();

  // A voice channel without a runtime is an expected state, not an error:
  // the user is in a channel but no voice session is active there.
  const voiceReady = channelId === undefined ? false : voiceRuntimeOpen(deps, channelId);

  // "Live" is an assertion about the channel, never about a leftover row.
  // A registry entry only counts while its bridge is alive *and* it belongs to
  // the channel the caller is in right now. Anything else is a ghost: the row
  // survives when a reconnect-looping publisher keeps MediaMTX "ready" (the
  // poller never sees the path vanish) or when the user changed channels. It
  // is dropped here so the card cannot promise a stream nobody can see.
  const candidate = registry.ownerStream(userId);
  // Grace period: a fresh row belongs to a bridge that is still attaching
  // (ffmpeg spawn, plain transport, produce). Pruning it in that window would
  // let the poller and the manual start bridge the same path twice - which is
  // how one stream ended up as two tiles in the channel.
  const entryAge = candidate ? Date.now() - candidate.startedAt : 0;
  const stale = candidate !== undefined && entryAge > 60_000;
  const bridged =
    candidate !== undefined &&
    channelId !== undefined &&
    candidate.channelId === channelId &&
    deps.manager.isBridged(candidate.path);
  if (candidate && !bridged && stale) registry.remove(candidate.path);
  const ownEntry = bridged ? candidate : undefined;

  // An ingress without a bridge is its own state - OBS is pushing, nobody sees
  // it - and it is exactly the case that used to be reported as "live".
  const ingest =
    ownEntry === undefined && path !== undefined && reachable
      ? await (deps.isPathReady?.(path) ?? Promise.resolve(false))
      : false;
  const ownState: StatusSnapshot["ownState"] = ownEntry ? "live" : ingest ? "ingest" : "offline";

  // Role restriction (from stream-with-friends): visibility hangs on the
  // viewer, not the streamer. An empty list means everyone sees the streams.
  const allowed = deps.allowedRoleIds?.() ?? [];
  const callerRoles = deps.roleIds ? await deps.roleIds(userId) : [];
  const canSee = isAllowedByRoles(callerRoles, allowed);

  const now = Date.now();
  const streams =
    channelId && canSee
      ? await Promise.all(
          registry.listChannel(channelId).map(async (entry) => {
            const stats = deps.manager.presence?.stats(entry.path);
            return {
              path: entry.path,
              userId: entry.userId,
              displayName: await deps.displayName(entry.userId),
              protocol: entry.protocol,
              startedAt: entry.startedAt,
              // Presence count wins (stream port); 0 until tracked.
              viewers: stats ? stats.viewers : 0,
              peakViewers: stats?.peakViewers ?? 0,
              durationSeconds: Math.max(0, Math.round((now - entry.startedAt) / 1000)),
              hlsUrl: hlsUrlFor(deps.mediaMtx, entry.path),
            };
          }),
        )
      : [];

  const snapshot: StatusSnapshot = {
    channelId,
    voiceReady,
    activeStreams: channelId ? registry.countForChannel(channelId) : 0,
    maxStreams: registry.maxStreams(),
    own: ownEntry ? { path: ownEntry.path, startedAt: ownEntry.startedAt, protocol: ownEntry.protocol } : null,
    ownState,
    streams,
    mediaMtxReachable: reachable,
  };

  if (path) {
    snapshot.publish = {
      path: displayPath(path),
      rtmp: rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, path),
      srt: srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, path),
      whip: whipUrl(deps.mediaMtx.publishHost, deps.mediaMtx.whipPort, path),
      hlsUrl: hlsUrlFor(deps.mediaMtx, path),
    };
  }
  snapshot.log = deps.log?.(userId) ?? [];
  snapshot.blocked = deps.blocked?.(userId);
  snapshot.maxBitrateKbps = deps.maxBitrateKbps?.() ?? 0;

  // Quality choice: always visible, with the OBS values behind the preset.
  {
    const stored = deps.quality ? await deps.quality(userId).catch(() => undefined) : undefined;
    const preset = normalizeQuality(stored) ?? DEFAULT_QUALITY;
    const q = QUALITY_PRESETS[preset];
    snapshot.quality = {
      preset,
      width: q.width,
      height: q.height,
      fps: q.fps,
      videoBitrateKbps: q.videoBitrateKbps,
      audioBitrateKbps: q.audioBitrateKbps,
    };
  }
  if (!channelId) snapshot.hint = "Join a voice channel to stream or watch.";
  else if (ownState === "ingest")
    snapshot.hint = path
      ? `Ingest running on ${displayPath(path)} - not in this channel yet. Start it to bring it in.`
      : "Ingest running, but not in this channel yet.";
  else if (!voiceReady && (snapshot.activeStreams ?? 0) > 0)
    snapshot.hint = "Stream ready, but nobody is in this channel - it starts playing as soon as someone joins the voice channel.";
  else if (!voiceReady) snapshot.hint = "Voice in this channel is idle - start a voice session to go live.";
  else if (!reachable) snapshot.hint = "MediaMTX is not reachable - the ingest sidecar may be down.";
  return snapshot;
}

/** start action / castmate-watch: bridges the caller's path into their channel. */
export async function startStream(deps: ActionDeps, userId: number, path?: string): Promise<string> {
  const blocked = deps.blocked?.(userId);
  if (blocked) return blocked;
  const own = path ?? (await deps.pathForUser(userId));
  if (!own) {
    return "CastMate: no stream path yet - run /castmate-regenerate first.";
  }
  const channelId = await deps.channelIdForUser(userId);
  if (channelId !== undefined && deps.canShareScreen) {
    const allowed = await deps.canShareScreen(userId, channelId).catch(() => false);
    if (!allowed) {
      return "You need the Share Screen permission in this voice channel to stream.";
    }
  }
  // Fail before allocating the stream slot: without a usable ffmpeg nothing
  // can be bridged, so do not register state that would only be cleaned up again.
  const ffmpegBin = deps.ffmpegPath?.();
  if (ffmpegBin) {
    const probe = probeFfmpeg(ffmpegBin);
    if (!probe.ok) {
      return `CastMate: ffmpeg is not usable (${ffmpegBin}). Set dependencyInstall=install and run /castmate-install-deps, or fix ffmpegPath. (${probe.message})`;
    }
  }
  const result = await deps.manager.startForPath(own, userId, "manual", channelId);
  return result.message;
}

/** stop action / castmate-stop. */
export async function stopStream(deps: ActionDeps, userId: number): Promise<string> {
  const stopped = await deps.manager.stopForUser(userId);
  return stopped ? "CastMate: your stream was stopped." : "CastMate: you have no running stream.";
}
