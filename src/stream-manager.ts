/**
 * Stream manager (S2): the piece that turns a MediaMTX ingest into a stream
 * in the Sharkord voice router, and takes it down again.
 *
 * One flow per stream:
 *
 *   MediaMTX path goes live (polled)
 *     -> bridge: ctx.voice.createWebRtcTransport / getRouter on the channel
 *        -> PlainTransport? No: the host's createStream takes mediasoup
 *           Producers, so the manager asks the channel router for a
 *           PlainTransport, spawns ffmpeg -c copy -> RTP into it,
 *           consumes the RTP as video/audio producers,
 *           then ctx.voice.createStream({ producers }).
 *     -> registry entry with the ffmpeg pid and the stream id
 *
 * Every host call that throws without a voice runtime is caught and turned
 * into a normal result (CMATE-016/017/018): the caller gets a message, the
 * plugin keeps running.
 *
 * No host object is imported at module level except types, so the manager is
 * fully testable with a fake context (see tests/unit/stream-manager.test.ts).
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import { buildFfmpegArgs, spawnBridge, type BridgeHandle, type SpawnFn } from "./bridge";
import { displayPath, rtmpUrl, srtUrl } from "./paths";
import type { PresenceBook, PresenceStats } from "./presence";
import { StreamRegistry } from "./stream-registry";
import type { MediaMtxConfig, StreamEntry } from "./types";

/** How often the MediaMTX path list is polled (ms). Not a busy loop. */
export const POLL_INTERVAL_MS = 4000;

/** Minimal logger contract (ctx.logger). */
export interface Logger {
  log: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/**
 * Redacts credentials from a message before it is logged: MediaMTX ingest
 * URLs can carry `user:pass@` and `?secret=` style parameters.
 */
export function redactLog(message: string): string {
  return message
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@")
    .replace(/\b(secret|password|pass|token|key)=([^&\s]+)/gi, "$1=***");
}

/**
 * The slice of the host context the manager touches. Kept structural so the
 * tests do not need the real SDK or mediasoup.
 */
export interface StreamManagerDeps {
  logger: Logger;
  dataPath: string;
  mediaMtx: MediaMtxConfig & { apiHost?: string; rtspPort?: number };
  registry: StreamRegistry;
  /** Reads live paths from MediaMTX; never throws. */
  listActivePaths: (config: MediaMtxConfig) => Promise<{
    paths: Array<{ name: string; source?: string | null; readers?: number; bytesReceived?: number }>;
    error?: string;
  }>;
  /** Resolves a registration by path, to map ingest paths to users. */
  findRegistrationByPath: (path: string) => Promise<{ userId: number; secretHash: string | null } | undefined>;
  /**
   * PATCHes one MediaMTX path config (platform.patchPathConfig). When set, a
   * start first ensures the path exists as a publisher path and checks the
   * answer; when absent (tests without MediaMTX) the step is skipped.
   */
  patchPathConfig?: (
    config: MediaMtxConfig,
    pathName: string,
    values: Record<string, unknown>,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Host voice API (ctx.voice), structural. */
  voice: VoiceApi;
  /** Starts ffmpeg; injectable so tests assert the args without a process. */
  spawn?: SpawnFn;
  /** ffmpeg binary, from a setting. */
  ffmpegPath?: string;
  /** Clock, injectable for tests. */
  now?: () => number;
  /**
   * Idle timeout in minutes (S3). 0 or missing = disabled (the pre-0.1.2
   * behaviour, immediate stop when MediaMTX no longer lists the path). Read on
   * every poll so a settings change applies without a reload.
   */
  idleTimeoutMinutes?: () => number;
  /** Channel limit read from settings; default 6 (CMATE-015). */
  maxStreams?: () => number;
  /** The voice channel a user is connected to, from the host's voice state. */
  channelIdForUser?: (userId: number) => Promise<number | undefined>;
  /**
   * Presence book (port from stream-with-friends): counts who is really in the
   * voice channel. Optional so older tests keep working; without it the
   * status answer falls back to the byte-based reader count.
   */
  presence?: PresenceBook;
  /**
   * Members of a channel at the moment a stream goes live, used to seed the
   * presence count. Returns ids only; the manager filters the streamer out.
   */
  channelMembers?: (channelId: number) => number[];
  /**
   * Notifications (port from stream-with-friends). `onLive` fires exactly once
   * per (user, channel) session, and only after MediaMTX reports a real
   * publisher - never when a user merely receives their URL.
   */
  notify?: {
    onLive?: (entry: StreamEntry) => void | Promise<void>;
    onStopped?: (entry: StreamEntry, stats: PresenceStats) => void | Promise<void>;
  };
}

/**
 * The voice functions used. `createWebRtcTransport` is part of the S2 design
 * (CMATE-018) and deliberately called on start so a missing runtime fails
 * here, before ffmpeg is spawned.
 */
export interface VoiceApi {
  createWebRtcTransport: (channelId: number) => Promise<unknown>;
  getRouter: (channelId: number) => RouterLike;
  createStream: (options: {
    channelId: number;
    title: string;
    key: string;
    ownerUserId?: number;
    producers: { audio?: unknown; video?: unknown };
  }) => { streamId: number; remove: () => void };
  getListenInfo: () => { ip: string; announcedAddress?: string };
  getState?: (channelId: number) => { externalStreams?: Record<number, { tracks?: { audio?: boolean; video?: boolean } }> };
}

/** The mediasoup Router as far as the manager uses it. */
export interface RouterLike {
  rtpCapabilities: unknown;
  createPlainTransport: (options: Record<string, unknown>) => Promise<PlainTransportLike>;
}

export interface PlainTransportLike {
  id: string;
  tuple?: { localPort?: number; localAddress?: string };
  sctpTuple?: unknown;
  connect: (options: { ip: string; port: number; rtcpPort?: number }) => Promise<void>;
  produce: (options: Record<string, unknown>) => Promise<ProducerLike>;
  close: () => void;
}

export interface ProducerLike {
  id: string;
  kind: string;
  close: () => void;
  observer: { on: (event: "close", handler: () => void) => void };
}

/** Result of a start attempt: a message for the user, never a throw. */
export type StartResult =
  | { ok: true; entry: StreamEntry; message: string }
  | {
      ok: false;
      reason: "no-voice" | "limit" | "duplicate" | "unknown-path" | "bridge" | "media" | "not-live";
      message: string;
    };

/** Internal per-stream bridge state: handle + producers + transPort. */
interface RunningBridge {
  ffmpeg?: BridgeHandle;
  plain?: PlainTransportLike;
  video?: ProducerLike;
  audio?: ProducerLike;
  stream?: { streamId: number; remove: () => void };
}

export class StreamManager {
  private running = new Map<string, RunningBridge>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private closed = false;
  /**
   * Idle tracking per bridged path (S3): since when MediaMTX reports no
   * advancing ingest, and the byte counter seen last. Only entries for
   * bridged paths exist; resuming ingest deletes the entry.
   */
  private idle = new Map<string, { since: number; lastBytes?: number }>();

  constructor(private readonly deps: StreamManagerDeps) {}

  /** The registry, for actions and pages. */
  get registry(): StreamRegistry {
    return this.deps.registry;
  }

  /** The presence book (viewer counting), when the host wired one. */
  get presence(): PresenceBook | undefined {
    return this.deps.presence;
  }

  /**
   * The voice state of a channel, read through `ctx.voice.getState`.
   *
   * Throws exactly like the host when the channel has no live voice runtime
   * ("Voice runtime not found for channel ID N") - callers that only want to
   * know whether a runtime is open catch it. Without a `getState` in the
   * injected voice API (older tests) there is nothing to ask, so an empty
   * state is returned instead of a fake failure.
   */
  voiceState(channelId: number): { externalStreams?: Record<number, unknown> } {
    if (!this.deps.voice.getState) return {};
    return this.deps.voice.getState(channelId);
  }

  /** Logging goes through redactLog: no credential ever reaches the host log. */
  private info(message: string): void {
    this.deps.logger.log(redactLog(message));
  }

  private debug(message: string): void {
    this.deps.logger.debug(redactLog(message));
  }

  private error(message: string): void {
    this.deps.logger.error(redactLog(message));
  }

  /**
   * Starts polling MediaMTX for path changes. Idempotent: a second call keeps
   * the first timer (CMATE-025's spirit for plugin-side state).
   */
  startPolling(intervalMs = POLL_INTERVAL_MS): void {
    if (this.pollTimer || this.closed) return;
    this.pollTimer = setInterval(() => void this.pollOnce(), intervalMs);
    // Do not keep the process alive for the poll.
    (this.pollTimer as { unref?: () => void }).unref?.();
    this.debug(`CastMate: polling MediaMTX every ${intervalMs}ms`);
  }

  stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /**
   * One poll: read live paths, start bridges for registered ones, stop
   * bridges whose path went idle. Never throws; errors are logged once per
   * poll and the loop keeps going (CMATE-026).
   */
  async pollOnce(): Promise<void> {
    if (this.polling || this.closed) return;
    this.polling = true;
    try {
      const { paths, error } = await this.deps.listActivePaths(this.deps.mediaMtx);
      if (error) {
        this.error(`CastMate: MediaMTX poll failed: ${error}`);
        return;
      }
      const live = new Set(paths.map((p) => p.name));
      this.debug(`CastMate: MediaMTX reports ${live.size} live path(s)`);

      const timeoutMinutes = this.idleTimeoutMinutes();

      // Paths that went away: tear their bridges down. With an idle timeout
      // they first stay up for the timeout (see trackIdle), so a short
      // reconnect of OBS does not kill the stream; without one the old
      // behaviour (stop on the next poll) is kept.
      for (const entry of this.deps.registry.listAll()) {
        if (!live.has(entry.path) && this.running.has(entry.path) && timeoutMinutes <= 0) {
          this.info(`CastMate: ingest for ${entry.path} ended, stopping stream`);
          await this.stopByPath(entry.path, "ingest ended");
        }
      }

      // Idle timeout: a bridged path without an active publisher is stopped
      // after `idleTimeoutMinutes`, through the same stop path /castmate-stop
      // uses. The message states what MediaMTX reported, never "live".
      if (timeoutMinutes > 0) {
        const byName = new Map(paths.map((p) => [p.name, p]));
        const now = this.clock();
        for (const entry of this.deps.registry.listAll()) {
          if (!this.running.has(entry.path)) continue;
          const publisherLive = this.hasActivePublisher(byName.get(entry.path));
          const idleFor = this.trackIdle(entry.path, publisherLive, byName.get(entry.path)?.bytesReceived, now);
          if (idleFor === undefined || idleFor < timeoutMinutes * 60_000) continue;
          this.info(
            `CastMate: MediaMTX reported no ingest for ${entry.path} for ${timeoutMinutes} minute(s), stopping stream`,
          );
          await this.stopByPath(
            entry.path,
            `no ingest for ${timeoutMinutes} minute(s) - MediaMTX reported no active publisher`,
          );
        }
      }

      // New publishers: bridge each registered path once.
      for (const path of paths) {
        if (this.deps.registry.has(path.name)) continue;
        const registration = await this.deps.findRegistrationByPath(path.name);
        if (!registration) {
          this.debug(`CastMate: live path ${path.name} has no registration, ignored`);
          continue;
        }
        await this.startForPath(path.name, registration.userId, "auto");
      }

      // Presence + Live-Ping (übernommen aus stream-with-friends): gezählt
      // wird erst, wenn MediaMTX einen echten Publisher meldet - nicht, wenn
      // jemand nur seine URL bekommt. Der Ping feuert genau einmal pro Sitzung.
      const presence = this.deps.presence;
      if (presence) {
        const byName = new Map(paths.map((p) => [p.name, p]));
        for (const entry of this.deps.registry.listAll()) {
          if (!this.hasActivePublisher(byName.get(entry.path))) continue;
          if (presence.has(entry.path)) continue;
          const members = this.deps.channelMembers?.(entry.channelId) ?? [];
          presence.track(entry.path, entry.userId, members, entry.startedAt);
          this.info(
            `CastMate: ${entry.path} is live (publisher confirmed), ${presence.stats(entry.path)?.viewers ?? 0} viewer(s) present`,
          );
          try {
            await this.deps.notify?.onLive?.(entry);
          } catch (err) {
            this.error(`CastMate: live ping failed for ${entry.path}: ${describe(err)}`);
          }
        }
      }
    } catch (err) {
      this.error(`CastMate: poll error: ${describe(err)}`);
    } finally {
      this.polling = false;
    }
  }

  /**
   * Starts a bridge for a path in the channel the user is in.
   *
   * The voice runtime check comes first: createWebRtcTransport throws when the
   * channel has none, which is exactly CMATE-017's carrier, and the answer is
   * a plain message instead of an exception (CMATE-016).
   */
  async startForPath(
    path: string,
    userId: number,
    trigger: "auto" | "manual",
    channelId?: number,
  ): Promise<StartResult> {
    const targetChannel = channelId ?? (await this.deps.channelIdForUser?.(userId));
    if (targetChannel === undefined) {
      return {
        ok: false,
        reason: "no-voice",
        message: "Join a voice channel first - CastMate streams into the voice channel you are in.",
      };
    }
    if (this.deps.registry.has(path)) {
      return { ok: false, reason: "duplicate", message: `A stream for ${path} is already running.` };
    }
    if (this.deps.registry.ownerStream(userId)) {
      return { ok: false, reason: "duplicate", message: "You already have a stream running - stop it first." };
    }
    if (this.deps.registry.isFull(targetChannel)) {
      return {
        ok: false,
        reason: "limit",
        message: `This voice channel is at its limit of ${this.deps.registry.maxStreams()} streams.`,
      };
    }

    // Honesty gate: a bridge is only started for a path MediaMTX reports as a
    // live publisher. The registry alone is never evidence - without an OBS
    // ingest there is nothing to bridge, and claiming live would be a lie.
    const ingest = await this.checkIngest(path);
    if (!ingest.live) {
      // The path may simply be unknown to MediaMTX yet: create/repair it as a
      // publisher path via the API, check that answer, then ask again. A
      // still-idle path answers with the exact OBS settings, never success.
      const prepared = await this.ensurePath(path);
      if (!prepared.ok) return { ok: false, reason: "not-live", message: prepared.message };
      const recheck = await this.checkIngest(path);
      if (!recheck.live) return { ok: false, reason: "not-live", message: recheck.message };
    }

    // CMATE-017/018: without a runtime this throws; treat it as a condition.
    try {
      await this.deps.voice.createWebRtcTransport(targetChannel);
    } catch (err) {
      this.debug(`CastMate: no voice runtime for channel ${targetChannel}: ${describe(err)}`);
      return {
        ok: false,
        reason: "no-voice",
        message: "No voice channel is open here - join the voice channel first, then start the stream.",
      };
    }
    this.debug(`CastMate: voice runtime open for channel ${targetChannel}, bridging ${path}`);

    const startedAt = (this.deps.now ?? Date.now)();
    const entry: StreamEntry = {
      path,
      userId,
      channelId: targetChannel,
      protocol: "unknown",
      startedAt,
    };
    // Reserve the slot first so two poll ticks cannot both pass the limit.
    const added = this.deps.registry.add(entry);
    if (!added.ok) {
      return {
        ok: false,
        reason: added.reason,
        message:
          added.reason === "limit"
            ? `This voice channel is at its limit of ${this.deps.registry.maxStreams()} streams.`
            : "That stream is already running.",
      };
    }

    const running: RunningBridge = {};
    this.running.set(path, running);

    try {
      const attached = await this.attachMedia(path, targetChannel, userId, running);
      if (!attached.ok) {
        await this.stopByPath(path, attached.message);
        return { ok: false, reason: "media", message: attached.message };
      }
      const title = path.split("/").pop() ?? path;
      const stream = this.deps.voice.createStream({
        channelId: targetChannel,
        title: `CastMate: ${title}`,
        key: path,
        ownerUserId: userId,
        producers: { video: running.video, audio: running.audio },
      });
      running.stream = stream;
      const updated = this.deps.registry.update(path, { streamId: stream.streamId, processId: running.ffmpeg?.pid });
      this.info(
        `CastMate: ${trigger} stream started for ${path} in channel ${targetChannel} (stream ${stream.streamId})`,
      );
      return {
        ok: true,
        entry: updated ?? entry,
        message: `Stream for ${path} is live in your voice channel.`,
      };
    } catch (err) {
      this.error(`CastMate: could not start stream for ${path}: ${describe(err)}`);
      await this.stopByPath(path, "start failed");
      return { ok: false, reason: "bridge", message: `Stream could not be started: ${describe(err)}` };
    }
  }

  /** Optional hook the host context provides: channel of a user. */
  private get channelIdForUserHook(): ((userId: number) => Promise<number | undefined>) | undefined {
    return this.deps.channelIdForUser;
  }

  /** Injected clock (tests drive the idle timeout with it). */
  private clock(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Configured idle timeout in minutes, sanitized: 0 = disabled. */
  private idleTimeoutMinutes(): number {
    const value = Number(this.deps.idleTimeoutMinutes?.() ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  /**
   * MediaMTX evidence that a publisher is still pushing on a path: the path is
   * listed AND reports source "publisher". A missing path or a path without
   * a publisher source is no ingest, whatever the registry says.
   */
  private hasActivePublisher(pathInfo?: { source?: string | null }): boolean {
    return pathInfo !== undefined && (pathInfo.source ?? "") === "publisher";
  }

  /**
   * Updates the idle bookkeeping for one bridged path and returns how long it
   * has been idle in ms (undefined while ingest is live).
   *
   * Ingest is considered resumed when the publisher source is back - or when
   * the received-byte counter advanced since the last poll (a publisher that
   * omits `source` still moves bytes). The entry is deleted on resume, so the
   * next outage starts counting from zero.
   */
  private trackIdle(path: string, publisherLive: boolean, bytes: number | undefined, now: number): number | undefined {
    const previous = this.idle.get(path);
    const bytesAdvanced = bytes !== undefined && previous?.lastBytes !== undefined && bytes > previous.lastBytes;
    if (publisherLive || bytesAdvanced) {
      this.idle.delete(path);
      return undefined;
    }
    const since = previous?.since ?? now;
    this.idle.set(path, { since, lastBytes: bytes ?? previous?.lastBytes });
    // One poll interval of slack: the timeout fires on the first poll at or
    // after the limit, not a whole interval later.
    return now - since + POLL_INTERVAL_MS;
  }

  /**
   * Asks MediaMTX whether the path is really live before anything is bridged.
   *
   * Not live (no publisher / path missing / API error) answers with the exact
   * OBS settings the user needs, read from the config - never a silent
   * success. An API error is reported as such: the path state is unknown, which
   * is not the same as live.
   */
  async checkIngest(
    path: string,
  ): Promise<{ live: true } | { live: false; message: string }> {
    const config = this.deps.mediaMtx;
    const rtmp = rtmpUrl(config.publishHost, config.rtmpPort, path);
    const srt = srtUrl(config.publishHost, config.srtPort, path);
    const obsHint = [
      `CastMate: MediaMTX reports no live ingest for ${displayPath(path)} - nothing to stream yet.`,
      `Connect OBS first (RTMP server: ${rtmp}, stream key: ${displayPath(path)}).`,
      `SRT alternative: ${srt}`,
    ].join("\n");

    const { paths, error } = await this.deps.listActivePaths(config);
    if (error) {
      return {
        live: false,
        message: `CastMate: MediaMTX is not reachable (${error}) - cannot verify ${displayPath(path)}. ${obsHint}`,
      };
    }
    const found = paths.find((p) => p.name === path);
    if (!found) return { live: false, message: obsHint };
    return { live: true };
  }

  /**
   * Makes sure MediaMTX knows the path as a publisher path before OBS is asked
   * to connect. The PATCH answer is checked, never assumed: a failed patch is
   * reported with its error instead of pretending the path is ready.
   */
  private async ensurePath(path: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const patch = this.deps.patchPathConfig;
    if (!patch) return { ok: true };
    const result = await patch(this.deps.mediaMtx, path, { source: "publisher" });
    if (!result.ok) {
      this.error(`CastMate: could not prepare MediaMTX path ${path}: ${result.error}`);
      return {
        ok: false,
        message: `CastMate: MediaMTX could not prepare path ${displayPath(path)} (${result.error}). Check the MediaMTX API and its path configuration.`,
      };
    }
    return { ok: true };
  }

  /**
   * Creates the PlainTransport on the channel router, connects ffmpeg's RTP to
   * it and produces video + audio. Split out so the failure steps are
   * individually testable.
   */
  private async attachMedia(
    path: string,
    channelId: number,
    userId: number,
    running: RunningBridge,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    let router: RouterLike;
    try {
      router = this.deps.voice.getRouter(channelId);
    } catch (err) {
      this.debug(`CastMate: no channel router for channel ${channelId}: ${describe(err)}`);
      return { ok: false, message: `No voice runtime for this channel (${describe(err)}).` };
    }

    const listen = this.deps.voice.getListenInfo();
    const plain = await router.createPlainTransport({
      listenIp: { ip: listen.ip, announcedIp: listen.announcedAddress },
      rtcpMux: true,
      comedia: true,
    });
    running.plain = plain;

    const videoPort = plain.tuple?.localPort ?? 0;
    // One transport, rtcpMux: mediasoup gives the video RTP on localPort and
    // the audio RTP on the next port. Both are stable for the transport's life.
    const audioPort = videoPort + 1;
    await plain.connect({ ip: "127.0.0.1", port: videoPort, rtcpPort: audioPort });

    running.video = await plain.produce({
      kind: "video",
      rtpParameters: {
        codecs: [{ mimeType: "video/H264", payloadType: 102, clockRate: 90000 }],
        encodings: [{ ssrc: 22222222 }],
      },
    });
    running.audio = await plain.produce({
      kind: "audio",
      rtpParameters: {
        codecs: [{ mimeType: "audio/opus", payloadType: 111, clockRate: 48000, channels: 2 }],
        encodings: [{ ssrc: 11111111 }],
      },
    });

    const args = buildFfmpegArgs({
      mediaMtx: this.deps.mediaMtx,
      path,
      targets: {
        host: "127.0.0.1",
        videoPort,
        audioPort,
        videoPayloadType: 102,
        audioPayloadType: 111,
      },
    });

    const spawn = this.deps.spawn;
    if (!spawn) return { ok: false, message: "No process spawner available." };
    const bridge = spawnBridge(spawn, this.deps.ffmpegPath ?? "ffmpeg", args);
    if (!bridge.ok) return { ok: false, message: `ffmpeg could not start: ${bridge.error}` };
    running.ffmpeg = bridge.handle;
    void bridge.handle.exited.then((code) => {
      if (this.closed) return;
      if (code !== 0 && this.deps.registry.has(path)) {
        this.error(`CastMate: ffmpeg for ${path} exited with ${code}`);
        void this.stopByPath(path, "ffmpeg exited");
      }
    });
    return { ok: true };
  }

  /** Stops one stream by path: ffmpeg, producers, transport, voice stream. */
  async stopByPath(path: string, reason = "requested"): Promise<boolean> {
    const running = this.running.get(path);
    this.running.delete(path);
    this.idle.delete(path);
    const entry = this.deps.registry.remove(path);
    if (!running && !entry) return false;

    // Presence-Statistik vor dem Aufräumen sichern (übernommen aus
    // stream-with-friends): sie ist die einzige Quelle für Peak und Dauer.
    const stats = this.deps.presence?.stats(path);
    this.deps.presence?.drop(path);

    try {
      if (running?.ffmpeg) await running.ffmpeg.stop();
    } catch (err) {
      this.error(`CastMate: ffmpeg stop failed for ${path}: ${describe(err)}`);
    }
    try {
      running?.stream?.remove();
    } catch (err) {
      this.error(`CastMate: stream remove failed for ${path}: ${describe(err)}`);
    }
    try {
      running?.video?.close();
      running?.audio?.close();
      running?.plain?.close();
    } catch (err) {
      this.error(`CastMate: media close failed for ${path}: ${describe(err)}`);
    }
    this.info(`CastMate: stream stopped for ${path} (${reason})`);

    // Abschlussbilanz nur, wenn wirklich etwas lief: ohne Presence-Eintrag
    // gab es nie einen Publisher, und dann wäre eine Bilanz erfunden.
    if (entry && stats) {
      try {
        await this.deps.notify?.onStopped?.(entry, stats);
      } catch (err) {
        this.error(`CastMate: stop summary failed for ${path}: ${describe(err)}`);
      }
    }
    return true;
  }

  /** Stops the caller's own stream. */
  async stopForUser(userId: number): Promise<boolean> {
    const entry = this.deps.registry.ownerStream(userId);
    if (!entry) return false;
    return this.stopByPath(entry.path, "user stopped");
  }

  /** voice:runtime_closed - everything in that channel goes down. */
  async onRuntimeClosed(channelId: number): Promise<number> {
    const entries = this.deps.registry.listChannel(channelId);
    for (const entry of entries) await this.stopByPath(entry.path, "voice runtime closed");
    return entries.length;
  }

  /** voice:runtime_initialized - nothing to start eagerly; log for ops. */
  onRuntimeInitialized(channelId: number): void {
    this.debug(`CastMate: voice runtime ready for channel ${channelId}`);
  }

  /** onUnload: kill ffmpeg, close producers/transports/streams, stop polling. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.stopPolling();
    for (const entry of this.deps.registry.listAll()) {
      await this.stopByPath(entry.path, "plugin unloaded");
    }
    this.running.clear();
    this.idle.clear();
    this.deps.registry.clear();
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
