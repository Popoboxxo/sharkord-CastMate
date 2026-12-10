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

import { displayPath, rtmpUrl, srtUrl } from "./paths";
import { isAllowedByRoles } from "./roles";
import type { Logger, StreamManager } from "./stream-manager";
import type { MediaMtxConfig, StatusSnapshot } from "./types";
import { buildHlsUrl, DEFAULT_HLS_PORT } from "./viewer";

/** One line for a caught error: message only, never a stack or payload. */
function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Everything the actions need, injected so tests skip the host. */
export interface ActionDeps {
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
   * Live paths from MediaMTX (/v3/paths/list). When set, the status answer is
   * filtered by it: the registry alone is never evidence that a stream is live.
   */
  listActivePaths?: () => Promise<{ paths: Array<{ name: string }>; error?: string }>;
  /** Idle timeout in minutes (0 = disabled), echoed in the status answer. */
  idleTimeoutMinutes?: () => number;
  /**
   * Rollen der aufrufenden Person (übernommen aus stream-with-friends). Ohne
   * diesen Wert gilt jeder als "keine Rolle" - und sieht damit nur Streams,
   * solange keine Beschränkung gesetzt ist.
   */
  roleIds?: (userId: number) => Promise<number[]>;
  /** `allowedRoleIds` aus den Settings; leer = alle dürfen sehen. */
  allowedRoleIds?: () => string[];
  /** Plugin logger; optional so tests can omit it. */
  logger?: Logger;
}

/**
 * The public HLS base for the viewer: `hlsHost` when set (it may carry a
 * scheme and port), otherwise the publish host - the one host users already
 * know from their OBS settings. Port: an explicit one in the host wins,
 * otherwise `hlsPort` (default 8888). No secret is involved.
 */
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
    deps.logger?.debug(`CastMate: no voice runtime for channel ${channelId}: ${describe(err)}`);
    return false;
  }
}

/** status action: everything the three slots render, no secret inside. */
export async function buildStatus(deps: ActionDeps, userId: number): Promise<StatusSnapshot> {
  const channelId = await deps.channelIdForUser(userId);
  const path = await deps.pathForUser(userId);
  const registry = deps.manager.registry;
  const ownEntry = registry.ownerStream(userId);
  const reachable = await deps.isMediaMtxReachable();

  // Same truth source as the start command: /v3/paths/list. Only a path
  // MediaMTX reports live may be shown as live - a bridge can outlive its
  // ingest by one poll interval, and the badge must not be optimistic.
  // Without the probe (or with MediaMTX unreachable) the registry is all we
  // know, so it is shown unchanged.
  const active = deps.listActivePaths ? await deps.listActivePaths() : undefined;
  const liveByName =
    active && !active.error
      ? new Map(active.paths.map((p) => [p.name, p as { name: string; readers?: number }]))
      : undefined;

  // Rollen-Beschränkung (übernommen aus stream-with-friends): die Sichtbarkeit
  // hängt am Betrachter, nicht am Streamer. Leere Liste heißt "alle".
  const allowed = deps.allowedRoleIds?.() ?? [];
  const callerRoles = deps.roleIds ? await deps.roleIds(userId) : [];
  const canSee = isAllowedByRoles(callerRoles, allowed);

  // A voice channel without a runtime is an expected state, not an error:
  // the user is in a channel but no voice session is active there.
  const voiceReady = channelId === undefined ? false : voiceRuntimeOpen(deps, channelId);

  const now = Date.now();
  const streams =
    channelId && canSee
      ? (
          await Promise.all(
            registry.listChannel(channelId).map(async (entry) => {
              const stats = deps.manager.presence?.stats(entry.path);
              const readers = liveByName?.get(entry.path)?.readers ?? 0;
              return {
                path: entry.path,
                userId: entry.userId,
                displayName: await deps.displayName(entry.userId),
                protocol: entry.protocol,
                startedAt: entry.startedAt,
                // Anwesenheit gewinnt (Port aus stream-with-friends); die
                // MediaMTX-Leserzahl ist nur Rückfallebene, solange noch keine
                // Presence-Zählung läuft.
                viewers: stats ? stats.viewers : readers,
                peakViewers: stats?.peakViewers ?? 0,
                durationSeconds: Math.max(0, Math.round((now - entry.startedAt) / 1000)),
                hlsUrl: hlsUrlFor(deps.mediaMtx, entry.path),
              };
            }),
          )
        ).filter((stream) => !liveByName || liveByName.has(stream.path))
      : [];

  const ownLive = ownEntry !== undefined && (!liveByName || liveByName.has(ownEntry.path));

  const snapshot: StatusSnapshot = {
    channelId,
    voiceReady,
    activeStreams: streams.length,
    maxStreams: registry.maxStreams(),
    idleTimeoutMinutes: deps.idleTimeoutMinutes?.() ?? 0,
    own:
      ownEntry && ownLive
        ? { path: ownEntry.path, startedAt: ownEntry.startedAt, protocol: ownEntry.protocol }
        : null,
    streams,
    mediaMtxReachable: reachable,
    restricted: allowed.length > 0,
  };

  if (path) {
    snapshot.publish = {
      path: displayPath(path),
      rtmp: rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, path),
      srt: srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, path),
    };
  }
  if (!channelId) snapshot.hint = "Join a voice channel to stream or watch.";
  else if (!voiceReady) snapshot.hint = "Voice in this channel is idle - start a voice session to go live.";
  else if (!reachable) snapshot.hint = "MediaMTX is not reachable - the ingest sidecar may be down.";
  else if (ownEntry && !ownLive) snapshot.hint = "Your OBS ingest is not connected - MediaMTX reports no live path.";
  return snapshot;
}

/** start action / castmate-watch: bridges the caller's path into their channel. */
export async function startStream(deps: ActionDeps, userId: number, path?: string): Promise<string> {
  const own = path ?? (await deps.pathForUser(userId));
  if (!own) {
    return "CastMate: no stream path yet - run /castmate-regenerate first.";
  }
  const channelId = await deps.channelIdForUser(userId);
  const result = await deps.manager.startForPath(own, userId, "manual", channelId);
  return result.message;
}

/** stop action / castmate-stop. */
export async function stopStream(deps: ActionDeps, userId: number): Promise<string> {
  const stopped = await deps.manager.stopForUser(userId);
  return stopped ? "CastMate: your stream was stopped." : "CastMate: you have no running stream.";
}
