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
import type { StreamManager } from "./stream-manager";
import type { MediaMtxConfig, StatusSnapshot } from "./types";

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
}

/** status action: everything the three slots render, no secret inside. */
export async function buildStatus(deps: ActionDeps, userId: number): Promise<StatusSnapshot> {
  const channelId = await deps.channelIdForUser(userId);
  const path = await deps.pathForUser(userId);
  const registry = deps.manager.registry;
  const ownEntry = registry.ownerStream(userId);
  const reachable = await deps.isMediaMtxReachable();

  const streams = channelId
    ? await Promise.all(
        registry.listChannel(channelId).map(async (entry) => ({
          path: entry.path,
          userId: entry.userId,
          displayName: await deps.displayName(entry.userId),
          protocol: entry.protocol,
          startedAt: entry.startedAt,
          // MediaMTX readers count is the real viewer number; the registry
          // does not track it, so 0 until the next poll fills it.
          viewers: 0,
        })),
      )
    : [];

  const snapshot: StatusSnapshot = {
    channelId,
    activeStreams: channelId ? registry.countForChannel(channelId) : 0,
    maxStreams: registry.maxStreams(),
    own: ownEntry ? { path: ownEntry.path, startedAt: ownEntry.startedAt, protocol: ownEntry.protocol } : null,
    streams,
    mediaMtxReachable: reachable,
  };

  if (path) {
    snapshot.publish = {
      path: displayPath(path),
      rtmp: rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, path),
      srt: srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, path),
    };
  }
  if (!channelId) snapshot.hint = "Join a voice channel to stream or watch.";
  else if (!reachable) snapshot.hint = "MediaMTX is not reachable - the ingest sidecar may be down.";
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
