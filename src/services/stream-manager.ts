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
import { errorMessage } from "../utils/error";
import {
  BASELINE_31_PROFILE_LEVEL_ID,
  buildReaderUrl,
  probeSourceVideo,
  profileLevelId,
  profileLevelIdsMatch,
  resolveFfprobePath,
  type ProbedVideo,
} from "./codec-probe";
import { startBitrateWatch } from "./bitrate-watch";
import type { PresenceBook, PresenceStats } from "./presence";
import { blockStream } from "./stream-blocks";
import { StreamRegistry } from "./stream-registry";
import type { MediaMtxConfig, MediaMtxPath, StreamEntry } from "../types";

/** One codec entry of `router.rtpCapabilities`. */
interface RouterCodec {
  mimeType?: string;
  preferredPayloadType?: number;
  payloadType?: number;
  clockRate?: number;
  channels?: number;
  parameters?: Record<string, unknown>;
}

/** The slice of mediasoup `router.rtpCapabilities` the bridge depends on. */
interface RouterCapabilities {
  codecs?: RouterCodec[];
}

/** A codec entry shaped for `plain.produce({ rtpParameters: { codecs } })`. */
interface CodecChoice {
  payloadType: number;
  clockRate: number;
  channels?: number;
  parameters?: Record<string, unknown>;
}

/**
 * Picks the channel router's own codec entry instead of guessing a PT.
 *
 * mediasoup validates a producer against `router.rtpCapabilities` and rejects
 * anything else with "unsupported codec [mimeType:video/H264,
 * payloadType:102]" - which is exactly what MediaMTX's PT 102 hit on this
 * router. Empty capabilities (unit-test mocks) keep the historical defaults so
 * a mock does not have to describe the whole SDP.
 */
function pickCodec(
  caps: RouterCapabilities,
  mimeType: string,
  fallback: CodecChoice,
): CodecChoice {
  const wanted = mimeType.toLowerCase();
  const entry = (caps.codecs ?? []).find(
    (c) => String(c.mimeType ?? "").toLowerCase() === wanted,
  );
  if (!entry) return fallback;
  const payloadType = entry.preferredPayloadType ?? entry.payloadType;
  if (payloadType === undefined) return fallback;
  return {
    payloadType,
    clockRate: entry.clockRate ?? fallback.clockRate,
    channels: entry.channels ?? fallback.channels,
    parameters: entry.parameters ?? fallback.parameters,
  };
}

/**
 * Choose the router's H.264 entry for the publisher's bitstream.
 *
 * - matching entry for the probed profile/level -> copy mode, exact declaration
 * - no matching entry, but the router offers Baseline 3.1 -> transcode fallback
 *   (libx264 baseline) so the declaration is true
 * - probe failed -> keep the historical behaviour (first H.264 entry) and warn
 */
export function selectVideoCodec(
  caps: RouterCapabilities,
  probed: ProbedVideo | null,
): { codec: CodecChoice; transcode: boolean; warning?: string } {
  const fallback = pickCodec(caps, "video/h264", { payloadType: 102, clockRate: 90000 });
  const entries = (caps.codecs ?? []).filter(
    (c) => String(c.mimeType ?? "").toLowerCase() === "video/h264",
  );
  const toChoice = (entry: RouterCodec): CodecChoice => ({
    payloadType: entry.preferredPayloadType ?? entry.payloadType ?? fallback.payloadType,
    clockRate: entry.clockRate ?? fallback.clockRate,
    channels: entry.channels ?? fallback.channels,
    parameters: entry.parameters ?? fallback.parameters,
  });

  if (entries.length === 0) return { codec: fallback, transcode: false };

  const declared = probed?.profile ? profileLevelId(probed.profile, probed.level) : null;
  if (!declared) {
    return {
      codec: toChoice(entries[0]!),
      transcode: false,
      warning: "CastMate: could not probe the source video profile; declaring the router's first H.264 entry — the client may drop the video track.",
    };
  }

  const match = entries.find((e) => profileLevelIdsMatch(e.parameters?.["profile-level-id"], declared));
  if (match) return { codec: toChoice(match), transcode: false };

  const baseline = entries.find((e) =>
    profileLevelIdsMatch(e.parameters?.["profile-level-id"], BASELINE_31_PROFILE_LEVEL_ID),
  );
  if (baseline) {
    return {
      codec: toChoice(baseline),
      transcode: true,
      warning: `CastMate: source video profile ${declared} is not offered by the channel router; transcoding to Baseline 3.1.`,
    };
  }

  return {
    codec: toChoice(entries[0]!),
    transcode: false,
    warning: `CastMate: no router H.264 entry matches source profile ${declared}; declaring the first entry (profile-level-id ${String(entries[0]!.parameters?.["profile-level-id"] ?? "none")}) — the client may drop the video track.`,
  };
}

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
    paths: Array<{ name: string; source?: MediaMtxPath["source"]; readers?: number }>;
    error?: string;
  }>;
  /** Resolves a registration by path, to map ingest paths to users. */
  findRegistrationByPath: (path: string) => Promise<{ userId: number; secretHash: string | null } | undefined>;
  /** Host voice API (ctx.voice), structural. */
  voice: VoiceApi;
  /** Starts ffmpeg; injectable so tests assert the args without a process. */
  spawn?: SpawnFn;
  /** ffmpeg binary, from a setting. */
  ffmpegPath?: string;
  /** ffprobe binary; defaults to the sibling of ffmpegPath, then PATH. */
  ffprobePath?: string;
  /** Source probe; injectable so tests never spawn ffprobe. */
  probeVideo?: (options: {
    sourceUrl: string;
    protocol: "rtsp" | "rtmp";
    ffprobePath: string;
    loggers?: { debug?: (message: string) => void };
  }) => Promise<ProbedVideo | null>;
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Channel limit read from settings; default 6 (CMATE-015). */
  maxStreams?: () => number;
  /** The voice channel a user is connected to, from the host's voice state. */
  channelIdForUser?: (userId: number) => Promise<number | undefined>;
  /** Presence book (stream port): who is really in the channel. */
  presence?: PresenceBook;
  /** User ids currently in a voice channel (from the host's voice state). */
  channelMembers?: (channelId: number) => number[];
  /** Stream log sink (last 50 entries per user, shown in the UI). */
  logEvent?: (userId: number, message: string, isError?: boolean) => void;
  /** Bitrate ceiling in kbps; 0 or missing = no limit. */
  maxBitrateKbps?: () => number;
  /** Whether a user may stream into a channel (Share Screen there). */
  canStream?: (userId: number, channelId: number) => Promise<boolean>;
  /** Channel messages on real ingest events (live ping, stop summary). */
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
  /** mediasoup Producer.getStats(); optional for older mocks. */
  getStats?: () => Promise<ProducerStats[]>;
}

/** One mediasoup Producer.getStats() entry (inbound-rtp / outbound-rtp / ...). */
export interface ProducerStats {
  type?: string;
  bitrate?: number;
  packetCount?: number;
  byteCount?: number;
  framesDecoded?: number;
  score?: number;
}

/**
 * Aggregates the video producer's inbound-rtp reports: packets, bytes,
 * frames decoded and the mediasoup producer score. Returns null when the
 * producer exposes no getStats (older mocks). A video producer with
 * packets but 0 framesDecoded is exactly the "audio works, video tile
 * stays black" failure this diagnostic exists to surface.
 */
export async function sampleProducerHealth(
  producer: ProducerLike | undefined,
): Promise<{ packets: number; bytes: number; framesDecoded: number; score: number } | null> {
  const getStats = producer?.getStats;
  if (typeof getStats !== "function") return null;
  try {
    const stats = await getStats.call(producer);
    const inbound = stats.filter((s) => s.type === "inbound-rtp");
    if (inbound.length === 0) return null;
    return {
      packets: inbound.reduce((sum, s) => sum + (Number(s.packetCount) || 0), 0),
      bytes: inbound.reduce((sum, s) => sum + (Number(s.byteCount) || 0), 0),
      framesDecoded: inbound.reduce((sum, s) => sum + (Number(s.framesDecoded) || 0), 0),
      score: inbound.reduce((sum, s) => sum + (Number(s.score) || 0), 0),
    };
  } catch {
    return null;
  }
}

/** Result of a start attempt: a message for the user, never a throw. */
export type StartResult =
  | { ok: true; entry: StreamEntry; message: string }
  | { ok: false; reason: "no-voice" | "limit" | "duplicate" | "unknown-path" | "bridge" | "media"; message: string };

/** Internal per-stream bridge state: handle + producers + transPort. */
interface RunningBridge {
  ffmpeg?: BridgeHandle;
  plain?: PlainTransportLike;
  video?: ProducerLike;
  audio?: ProducerLike;
  stream?: { streamId: number; remove: () => void };
  bitrate?: { stop: () => void };
  healthTimer?: ReturnType<typeof setTimeout>;
}

function producerBitrateKbps(producer: ProducerLike | undefined): Promise<number> {
  const getStats = producer?.getStats;
  if (typeof getStats !== "function") return Promise.resolve(0);
  return Promise.resolve()
    .then(() => getStats.call(producer))
    .then((stats) => stats.reduce((sum, stat) => sum + (Number(stat?.bitrate) || 0), 0) / 1000)
    .catch(() => 0);
}

async function sampleRunningKbps(running: RunningBridge): Promise<number | undefined> {
  const hasStats = [running.video, running.audio].some(
    (producer) => typeof producer?.getStats === "function",
  );
  if (!hasStats) return undefined;
  const [video, audio] = await Promise.all([
    producerBitrateKbps(running.video),
    producerBitrateKbps(running.audio),
  ]);
  return video + audio;
}

export class StreamManager {
  private running = new Map<string, RunningBridge>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private closed = false;

  constructor(private readonly deps: StreamManagerDeps) {}

  /** The registry, for actions and pages. */
  get registry(): StreamRegistry {
    return this.deps.registry;
  }

  /** Presence book (stream port) for viewer counts in the status answer. */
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
  private logEvent(userId: number, message: string, isError = false): void {
    try {
      this.deps.logEvent?.(userId, message, isError);
    } catch {
      // the log sink must never break a stream
    }
  }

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

      // Paths that went away: tear their bridges down.
      for (const entry of this.deps.registry.listAll()) {
        if (!live.has(entry.path) && this.running.has(entry.path)) {
          this.info(`CastMate: ingest for ${entry.path} ended, stopping stream`);
          await this.stopByPath(entry.path, "ingest ended");
        }
      }

      // New publishers: bridge each registered path once.
      for (const path of paths) {
        // Idempotence: a row can vanish (voice runtime closed, user switched
        // channels) while its bridge is still alive. Without this check every
        // tick started another bridge for the same path - several external
        // streams, several black tiles in the channel.
        if (this.deps.registry.has(path.name) || this.running.has(path.name)) continue;
        const registration = await this.deps.findRegistrationByPath(path.name);
        if (!registration) {
          this.debug(`CastMate: live path ${path.name} has no registration, ignored`);
          continue;
        }
        // The auto bridge is still a stream into a channel: the streamer needs
        // Share Screen there, exactly like a manual start.
        const autoChannel = await this.deps.channelIdForUser?.(registration.userId);
        if (autoChannel !== undefined && this.deps.canStream) {
          const allowed = await this.deps.canStream(registration.userId, autoChannel).catch(() => false);
          if (!allowed) {
            this.debug(`CastMate: poll skips ${path.name}: streamer lacks Share Screen in channel ${autoChannel}`);
            continue;
          }
        }
        await this.startForPath(path.name, registration.userId, "auto");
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
    if (this.deps.registry.has(path) || this.running.has(path)) {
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
        this.logEvent(userId, `Stream could not start: ${attached.message}`, true);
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
      this.logEvent(userId, `Stream started in channel ${targetChannel}.`);
      // Presence count starts with the bridge; the streamer never counts.
      const present = this.deps.channelMembers?.(targetChannel) ?? [];
      this.deps.presence?.track(path, userId, present, startedAt);
      try {
        await this.deps.notify?.onLive?.(updated ?? entry);
      } catch (err) {
        this.debug(`CastMate: live ping failed for ${path}: ${describe(err)}`);
      }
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

  /**
   * True only when a bridge for this path is actually alive right now.
   *
   * A registry row is bookkeeping; it can outlive its ffmpeg, its producers or
   * its voice stream (a publisher that reconnect-loops keeps MediaMTX "ready",
   * so the poller never sees the path disappear and never tears the row down).
   * Status answers must therefore ask the manager, not the registry: process,
   * producers and stream all have to be present for "live".
   */
  isBridged(path: string): boolean {
    const running = this.running.get(path);
    if (!running) return false;
    return Boolean(running.ffmpeg && (running.video || running.audio) && running.stream);
  }

  /** Optional hook the host context provides: channel of a user. */
  private get channelIdForUserHook(): ((userId: number) => Promise<number | undefined>) | undefined {
    return this.deps.channelIdForUser;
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

    // The payload type has to be one the channel router advertises. MediaMTX
    // sends H.264 as PT 102, the router usually offers 96-101 - produce() then
    // fails with "unsupported codec [mimeType:video/H264, payloadType:102]",
    // which is what kept every bridge from starting.
    const caps = (router.rtpCapabilities ?? {}) as RouterCapabilities;
    const audioCodec = pickCodec(caps, "audio/opus", { payloadType: 111, clockRate: 48000, channels: 2 });

    // The bridge copies H.264, so the producer must declare the publisher's
    // real profile/level; a mismatch makes browsers drop the track silently.
    const protocol = "rtsp" as const;
    const sourceUrl = buildReaderUrl(this.deps.mediaMtx, path, protocol);
    const probe = this.deps.probeVideo ?? probeSourceVideo;
    const probed = await probe({
      sourceUrl,
      protocol,
      ffprobePath: resolveFfprobePath(this.deps.ffmpegPath, this.deps.ffprobePath),
      loggers: { debug: (m) => this.debug(m) },
    });
    const selection = selectVideoCodec(caps, probed);
    if (selection.warning) this.error(selection.warning);
    const videoCodec = selection.codec;

    const videoPort = plain.tuple?.localPort ?? 0;
    // One plain transport with rtcpMux listens on ONE RTP port; mediasoup
    // demultiplexes the streams by SSRC. Both ffmpeg outputs therefore go to
    // videoPort, and the SSRCs below are the ones ffmpeg is told to use -
    // otherwise the packets arrive under an SSRC the producer does not know,
    // which is why the channel tile stayed black while the player worked.
    const videoSsrc = 22222222;
    const audioSsrc = 11111111;
    await plain.connect({ ip: "127.0.0.1", port: videoPort });

    running.video = await plain.produce({
      kind: "video",
      rtpParameters: {
        codecs: [{ mimeType: "video/H264", ...videoCodec }],
        encodings: [{ ssrc: videoSsrc }],
      },
    });
    running.audio = await plain.produce({
      kind: "audio",
      rtpParameters: {
        codecs: [{ mimeType: "audio/opus", ...audioCodec }],
        encodings: [{ ssrc: 11111111 }],
      },
    });

    const args = buildFfmpegArgs({
      mediaMtx: this.deps.mediaMtx,
      path,
      targets: {
        host: "127.0.0.1",
        videoPort,
        audioPort: videoPort,
        videoSsrc,
        audioSsrc,
        videoPayloadType: videoCodec.payloadType,
        audioPayloadType: audioCodec.payloadType,
      },
      protocol,
      videoTranscode: selection.transcode,
    });

    const spawn = this.deps.spawn;
    if (!spawn) return { ok: false, message: "No process spawner available." };
    const bridge = spawnBridge(spawn, this.deps.ffmpegPath ?? "ffmpeg", args);
    if (!bridge.ok) return { ok: false, message: `ffmpeg could not start: ${bridge.error}` };
    running.ffmpeg = bridge.handle;
    void bridge.handle.exited.then((code) => {
      if (this.closed) return;
      // stopByPath removes the running entry before it kills ffmpeg, so an exit
      // that still finds this bridge registered is unexpected — for any code,
      // including 0. Leaving a dead bridge in the map kept isBridged() true.
      if (this.running.get(path) === running && this.deps.registry.has(path)) {
        this.error(`CastMate: ffmpeg for ${path} exited (code ${code})`);
        this.logEvent(userId, `ffmpeg exited unexpectedly (code ${code}).`, true);
        void this.stopByPath(path, "ffmpeg exited");
      }
    });
    // Bitrate ceiling: sampled from the producers, never by re-encoding.
    // Delayed video-health diagnostic: after ffmpeg should be streaming,
    // log the video producer's inbound-rtp counters so a black video tile
    // (audio ok, framesDecoded 0) is visible in the host log instead of
    // being indistinguishable from a healthy bridge.
    running.healthTimer = setTimeout(() => {
      void (async () => {
        if (this.closed || this.running.get(path) !== running) return;
        const health = await sampleProducerHealth(running.video);
        if (!health) {
          this.info(`CastMate: video health for ${path}: no inbound-rtp stats yet`);
          return;
        }
        // info, not debug: a black video tile must be visible in the host log
        // without debug verbosity.
        this.info(
          `CastMate: video health for ${path}: packets=${health.packets} bytes=${health.bytes} framesDecoded=${health.framesDecoded} score=${health.score}`,
        );
        if (health.packets > 0 && health.framesDecoded === 0) {
          this.error(
            `CastMate: video producer for ${path} received ${health.packets} packets but decoded 0 frames — check PT/SSRC/codec declaration`,
          );
        }
      })();
    }, 10_000);
    (running.healthTimer as { unref?: () => void }).unref?.();
    running.bitrate = startBitrateWatch({
      maxKbps: () => this.deps.maxBitrateKbps?.() ?? 0,
      sample: () => sampleRunningKbps(running),
      onOverLimit: (kbps, max) => {
        if (this.running.get(path) !== running) return;
        const message = `Stream stopped: sending about ${kbps} kbps, the server limit is ${max} kbps. Lower your bitrate in your streaming app and try again in a minute.`;
        blockStream(userId, message);
        this.logEvent(userId, message, true);
        void this.stopByPath(path, "bitrate limit");
      },
    });
    return { ok: true };
  }

  /** Stops one stream by path: ffmpeg, producers, transport, voice stream. */
  async stopByPath(path: string, reason = "requested"): Promise<boolean> {
    const running = this.running.get(path);
    this.running.delete(path);
    running?.bitrate?.stop();
    if (running?.healthTimer) clearTimeout(running.healthTimer);
    const entry = this.deps.registry.remove(path);
    // Presence stats survive the cleanup: the stop summary is built from them.
    const presenceStats = this.deps.presence?.stats(path);
    this.deps.presence?.drop(path);
    if (!running && !entry) return false;

    try {
      if (running?.ffmpeg) {
        // A killed-but-not-exiting ffmpeg must not block the command that
        // stopped it: /castmate-stop ran into the 30 s host timeout while the
        // tiles stayed on screen. Escalate instead of waiting forever.
        const stopped = await Promise.race([
          running.ffmpeg.stop().then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000)),
        ]);
        if (!stopped) this.debug(`CastMate: ffmpeg for ${path} did not exit in time, killing it`);
      }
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
    if (entry) {
      const isError = reason === "ffmpeg exited" || reason === "bitrate limit";
      this.logEvent(entry.userId, `Stream stopped: ${reason}.`, isError);
      const stats = presenceStats ?? {
        viewers: 0,
        peakViewers: 0,
        startedAt: entry.startedAt,
        viewerIds: [],
      };
      try {
        await this.deps.notify?.onStopped?.(entry, stats);
      } catch (err) {
        this.debug(`CastMate: stop summary failed for ${path}: ${describe(err)}`);
      }
    }
    return true;
  }

  /** Picks up a newly installed ffmpeg without a plugin reload. */
  setFfmpegPath(bin: string): void {
    this.deps.ffmpegPath = bin;
  }

  /** Stops the caller's own stream (reason is shown in the stream log). */
  async stopForUser(userId: number, reason = "user stopped"): Promise<boolean> {
    const entry = this.deps.registry.ownerStream(userId);
    if (!entry) return false;
    return this.stopByPath(entry.path, reason);
  }

  /**
   * Moves a running stream into another voice channel (streamer switched).
   * The ingest stays untouched: only the bridge is torn down and rebuilt.
   */
  async moveToChannel(path: string, userId: number, channelId: number): Promise<StartResult> {
    const entry = this.deps.registry.listAll().find((row) => row.path === path);
    if (!entry) return { ok: false, reason: "unknown-path", message: "No stream is running for this path." };
    await this.stopByPath(path, "channel switch");
    return this.startForPath(path, userId, "manual", channelId);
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
    this.deps.registry.clear();
  }
}

function describe(err: unknown): string {
  return errorMessage(err);
}
