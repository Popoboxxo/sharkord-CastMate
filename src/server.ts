/**
 * CastMate server entry (Plugin-SDK 2, Sharkord v0.0.33).
 *
 * S1: per-user stream paths, secret lifecycle, status.
 * S2: stream registry per channel, MediaMTX ingest polling, ffmpeg bridge into
 *     the Sharkord voice router, per-channel limit, voice runtime events, and
 *     the ingest config generator. No Docker spawn: MediaMTX is a compose
 *     sidecar the plugin only talks to over its HTTP API.
 *
 * Every command is registered here; the logic lives in ./commands.ts and
 * ./actions.ts so it is testable without the host.
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import type { Permission, PluginContext, UnloadPluginContext } from "@sharkord/plugin-sdk";
import { buildStatus, startStream, stopStream, type ActionDeps } from "./actions/handlers";
import {
  handleFfmpeg,
  handleLog,
  handleMe,
  handleRegenerate,
  handleRevoke,
  handleRevokeAll,
  handleRevokeUser,
  handleStatus,
  type HandlerDeps,
} from "./commands/handlers";
import { createMediamtxAuthHandler } from "./services/auth";
import { writeIngestConfig } from "./services/ingest-config";
import { kickActiveConnections, resolveMediaMtxConfig } from "./services/platform";
import { clampNumber } from "./utils/numbers";
import { ffmpegBuildForHost, ffprobeBuildForHost, installFfmpeg, installFfprobe, isInstallArmed, probeFfmpeg, resolveFfmpegBin } from "./services/dependency-install";
import { addStreamLog, clearStreamLog, getStreamLog } from "./services/stream-log";
import { getStreamBlock } from "./services/stream-blocks";
import { PresenceBook } from "./services/presence";
import { buildStartPing, buildStopSummary } from "./services/notify";
import { getQuality, handleQuality } from "./services/quality";
import { isAllowedByRoles, isRestrictionActive, joinRejection, parseAllowedRoleIds } from "./services/roles";
import { listActivePaths } from "./services/platform";
import { loadStore } from "./services/store";
import { StreamRegistry } from "./services/stream-registry";
import { StreamManager, type StreamManagerDeps } from "./services/stream-manager";
import { MANAGE_PLUGINS, type CastMateContract, type MediaMtxConfig, type MediaMtxPath } from "./types";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import type { SpawnFn } from "./services/bridge";

/**
 * Kills bridge ffmpeg processes that no instance tracks any more.
 *
 * A plugin toggle or a crash can orphan them: they keep reading the MediaMTX
 * path, so the fresh instance bridges the same path again. Two bridges mean two
 * external streams and two channel tiles, and the client's producer is torn
 * down on every restart - it plays for a second, then goes black.
 *
 * Matching is on the RTSP source URL, which only bridge processes carry; the
 * host process itself never contains it.
 */
async function killOrphanBridges(_config: MediaMtxConfig): Promise<void> {
  // "-payload_type" appears only in our bridge ffmpeg (the OBS publisher uses
  // -f flv), so the pattern cannot hit the host or a publisher.
  const pattern = "-payload_type";
  try {
    const res = spawnSync("pkill", ["-f", pattern], { stdio: "ignore" });
    // exit 1 means "nothing matched", which is the normal case
    if (res.status === 1) return;
  } catch {
    // pkill missing on the host: not fatal, the poller still guards duplicates
  }
}

/**
 * The host side of `SpawnFn`: a real ffmpeg process.
 *
 * The manager is deliberately host-free so it can be unit tested; the actual
 * process creation lives here. Without this wiring every bridge stopped at
 * "No process spawner available." right after the codec check passed.
 */
const hostSpawn: SpawnFn = (cmd, options) => {
  const [bin, ...args] = cmd;
  const child = nodeSpawn(bin, args, {
    stdio: [options.stdin, options.stdout, options.stderr],
  });
  const exited = new Promise<number>((resolve) => {
    child.on("exit", (code) => resolve(code ?? 0));
    child.on("error", () => resolve(-1));
  });
  return {
    pid: child.pid ?? -1,
    kill: (signal?: number | string) => {
      try {
        child.kill(signal as NodeJS.Signals | number | undefined);
      } catch {
        // already gone
      }
    },
    exited,
    stderr: child.stderr
      ? (Readable.toWeb(child.stderr) as unknown as ReadableStream<Uint8Array>)
      : null,
  };
};

/** Default cap when the setting is missing (CMATE-015). */
const DEFAULT_MAX_STREAMS = 6;

/** Everything onLoad builds once and hands to actions, events and unload. */
export interface CastMateRuntime {
  deps: HandlerDeps;
  actionDeps: ActionDeps;
  manager: StreamManager;
  registry: StreamRegistry;
  unsubscribers: Array<() => void>;
}

/** Builds the handler dependencies from the host context. */
export function createDeps(ctx: PluginContext<CastMateContract>): HandlerDeps {
  return {
    dataPath: ctx.dataPath,
    mediaMtx: resolveMediaMtxConfig(),
    displayName: async (userId) => (await ctx.users.get(userId))?.name ?? "user",
    hasPermission: (userId, permission) =>
      ctx.permissions.userCan(userId, permission as Permission),
  };
}

/**
 * Registers the S1 commands. Split out of onLoad so tests can pass a minimal
 * mock context: only commands.register is touched here.
 */
export function registerCommands(ctx: PluginContext<CastMateContract>, deps: HandlerDeps): void {
  ctx.commands.register({
    name: "castmate-me",
    description: "Show your CastMate stream path and whether a secret exists.",
    ephemeral: true,
    executes: async (invoker) => handleMe(deps, invoker.userId),
  });

  // Ephemeral: the answer carries the plaintext secret exactly once.
  ctx.commands.register({
    name: "castmate-regenerate",
    description: "Create or rotate your CastMate secret (shown once, privately).",
    ephemeral: true,
    executes: async (invoker) => handleRegenerate(deps, invoker.userId),
  });

  ctx.commands.register({
    name: "castmate-revoke",
    description: "Revoke your own CastMate secret (the stream path stays).",
    ephemeral: true,
    executes: async (invoker) => handleRevoke(deps, invoker.userId),
  });

  ctx.commands.register({
    name: "castmate-status",
    description: "Show MediaMTX reachability and your CastMate path.",
    ephemeral: true,
    executes: async (invoker) => handleStatus(deps, invoker.userId),
  });

  ctx.commands.register({
    name: "castmate-quality",
    description: "Choose your stream quality preset (hoch/mittel/niedrig) and see the OBS values.",
    args: [
      {
        name: "preset",
        description: "hoch, mittel or niedrig (omit to see the current preset and all choices).",
        type: "string",
        required: false,
      },
    ],
    ephemeral: true,
    executes: async (invoker, args) => handleQuality(deps.dataPath, invoker.userId, (args as { preset?: string } | undefined)?.preset),
  });

  ctx.commands.register({
    name: "castmate-log",
    description: "Show your recent CastMate stream events (start, stop, errors).",
    ephemeral: true,
    executes: async (invoker) => handleLog(invoker.userId),
  });

  ctx.commands.register({
    name: "castmate-install-deps",
    description: "Install ffmpeg into the plugin data directory after checking URL, SHA-256 and version (admin). Requires 'install' in the dependencyInstall setting.",
    requires: MANAGE_PLUGINS,
    ephemeral: true,
    executes: async (invoker) => handleFfmpeg(deps, invoker.userId),
  });

  ctx.commands.register({
    name: "castmate-revoke-user",
    description: "Revoke one user's CastMate registration (admin).",
    args: [{ name: "userId", description: "Sharkord user id", type: "number", required: true }],
    requires: MANAGE_PLUGINS,
    ephemeral: true,
    executes: async (invoker, args) => handleRevokeUser(deps, invoker.userId, args.userId),
  });

  // Deliberately NOT ephemeral: nothing secret is in the answer, and the
  // action is worth a channel-visible confirmation.
  ctx.commands.register({
    name: "castmate-revoke-all",
    description: "Revoke every CastMate registration (admin).",
    args: [
      {
        name: "confirm",
        description: "Must be true; there is no undo.",
        type: "boolean",
        required: true,
      },
    ],
    requires: MANAGE_PLUGINS,
    ephemeral: false,
    executes: async (invoker, args) => handleRevokeAll(deps, invoker.userId, args),
  });
}

/** S2 commands that need the stream manager. */
export function registerStreamCommands(ctx: PluginContext<CastMateContract>, actionDeps: ActionDeps): void {
  ctx.commands.register({
    name: "castmate-watch",
    description: "Start watching an ingest stream in your voice channel.",
    args: [{ name: "path", description: "MediaMTX path (default: your own)", type: "string", required: false }],
    ephemeral: true,
    executes: async (invoker, args) => startStream(actionDeps, invoker.userId, args.path),
  });

  ctx.commands.register({
    name: "castmate-stop",
    description: "Stop your own CastMate stream.",
    ephemeral: true,
    executes: async (invoker) => stopStream(actionDeps, invoker.userId),
  });
}

/** Registers the S2 actions the client slots call (CMATE-048: three args). */
export function registerActions(ctx: PluginContext<CastMateContract>, actionDeps: ActionDeps): void {
  ctx.actions.register({
    name: "castmate:status",
    description: "CastMate status for the calling user.",
    executes: async (invoker) => buildStatus(actionDeps, invoker.userId),
  });
  ctx.actions.register({
    name: "castmate:start",
    description: "Start bridging your ingest into your voice channel.",
    executes: async (invoker, payload) => startStream(actionDeps, invoker.userId, payload?.path),
  });
  ctx.actions.register({
    name: "castmate:stop",
    description: "Stop your own stream.",
    executes: async (invoker) => stopStream(actionDeps, invoker.userId),
  });
  ctx.actions.register({
    name: "castmate:paths",
    description: "Your RTMP/SRT publish URLs (no secret).",
    executes: async (invoker) => {
      const snapshot = await buildStatus(actionDeps, invoker.userId);
      return snapshot.publish ?? null;
    },
  });
}

/** The settings every S2 deployment reads (CMATE-015/049). */
export interface CastMateSettings {
  maxStreams: () => number;
  ffmpegPath: () => string;
  allowedRoleIds: () => string[];
  maxBitrateKbps: () => number;
  stopOnLeave: () => boolean;
  followChannelSwitch: () => boolean;
  dependencyInstall: () => string;
  ffmpegDownloadUrl: () => string;
  ffmpegDownloadSha256: () => string;
  ffprobeDownloadUrl: () => string;
  ffprobeDownloadSha256: () => string;
  clearInstallGate: () => void;
  ffmpegTimeoutMin: () => number;
}

export async function registerSettings(
  ctx: PluginContext<CastMateContract>,
): Promise<CastMateSettings> {
  const settings = await ctx.settings.register([
    {
      key: "maxStreams",
name: "Max. Streams pro Voice-Kanal",
description: "Wie viele CastMate-Streams gleichzeitig in einem Voice-Kanal laufen duerfen.",
      type: "number" as const,
      defaultValue: DEFAULT_MAX_STREAMS,
    },
    {
      key: "ffmpegPath",
name: "ffmpeg-Binary (Override)",
description: "Pfad zu ffmpeg; leer = vom Plugin installiertes bin/ffmpeg, dann PATH.",
      type: "string" as const,
      defaultValue: "",
    },
    {
      key: "dependencyInstall",
      name: "Dependencies installieren (Freigabe)",
      description:
        'Sicherheitsfreigabe fuer /castmate-install-deps: exakt "install" eintragen und den Befehl als Admin ausfuehren. Das Plugin laedt ffmpeg von der unten hinterlegten URL, prueft HTTPS, SHA-256 und den Testlauf (-version) und legt es im Plugin-Datenordner unter bin/ ab. Nach Erfolg wird dieses Feld automatisch geleert.',
      type: "string" as const,
      defaultValue: "",
    },
    {
      key: "ffmpegDownloadUrl",
name: "ffmpeg Download-URL (empfohlen)",
description: "Gepinnte ffmpeg-Download-URL, vorbelegt fuer die Server-Plattform.",
      type: "string" as const,
      defaultValue: ffmpegBuildForHost()?.url ?? "",
    },
    {
      key: "ffmpegDownloadSha256",
name: "ffmpeg SHA-256",
description: "Erwartete SHA-256 der Datei; bei Abweichung wird nichts geschrieben.",
      type: "string" as const,
      defaultValue: ffmpegBuildForHost()?.sha256 ?? "",
    },
    {
      key: "ffprobeDownloadUrl",
      name: "ffprobe Download-URL (empfohlen)",
      description: "Gepinnte ffprobe-Download-URL (gleiches Release wie ffmpeg), vorbelegt fuer die Server-Plattform.",
      type: "string" as const,
      defaultValue: ffprobeBuildForHost()?.url ?? "",
    },
    {
      key: "ffprobeDownloadSha256",
      name: "ffprobe SHA-256",
      description: "Erwartete SHA-256 der ffprobe-Datei; bei Abweichung wird nichts geschrieben.",
      type: "string" as const,
      defaultValue: ffprobeBuildForHost()?.sha256 ?? "",
    },
    {
      key: "ffmpegTimeoutMin",
name: "Download-Timeout (Minuten)",
description: "Maximale Wartezeit pro Download; Werte ausserhalb 1-60 fallen auf 10 zurueck.",
      type: "number" as const,
      defaultValue: 10,
    },
    {
      key: "maxBitrateKbps",
name: "Max. Stream-Bitrate (kbps)",
description: "0 = kein Limit. Bleibt ein Stream etwa 15 Sekunden darueber, wird er gestoppt und der Streamer eine Minute gesperrt.",
      type: "number" as const,
      defaultValue: 0,
    },
    {
      key: "stopOnLeave",
name: "Stream stoppen, wenn Streamer den Voice verlaesst",
description: "Beendet einen Stream, wenn sein Besitzer den Voice-Kanal verlaesst.",
      type: "boolean" as const,
      defaultValue: true,
    },
    {
      key: "followChannelSwitch",
name: "Stream folgt dem Streamer beim Kanalwechsel",
description: "Wird der Streamer in einen anderen Voice-Kanal verschoben, wandert der Stream mit.",
      type: "boolean" as const,
      defaultValue: true,
    },
    {
      key: "pollIntervalMs",
name: "MediaMTX-Abfrageintervall (ms)",
description: "Wie oft das Plugin MediaMTX fragt, welche Pfade live sind.",
      type: "number" as const,
      defaultValue: 4000,
    },
    {
      key: "defaultProtocol",
name: "Standard-Ingest-Protokoll",
description: "Protokoll, das fuer neue Registrierungen vorgeschlagen wird.",
      type: "enum" as const,
      defaultValue: "rtmp",
      options: [
        { value: "rtmp", label: "RTMP (universal)" },
        { value: "srt", label: "SRT (unstable networks)" },
      ],
    },
    {
      key: "allowedRoleIds",
name: "Streams auf Rollen beschraenken (Rollen-IDs, kommagetrennt)",
description: "Leer = alle duerfen Streams sehen. Gesetzt: nur Mitglieder dieser Rollen sehen die Streams und duerfen dem Voice nicht beitreten (sofern der Host den onBeforeVoiceJoin-Hook anbietet).",
      type: "string" as const,
      defaultValue: "",
    },
  ]);
  const timeoutMinutes = Math.floor(clampNumber(settings.get("ffmpegTimeoutMin"), 1, 60, 10));
  return {
    maxStreams: () => Number(settings.get("maxStreams") ?? DEFAULT_MAX_STREAMS),
    ffmpegPath: () => resolveFfmpegBin(String(settings.get("ffmpegPath") ?? ""), ctx.dataPath),
    allowedRoleIds: () => parseAllowedRoleIds(settings.get("allowedRoleIds") ?? ""),
    maxBitrateKbps: () => Math.floor(clampNumber(settings.get("maxBitrateKbps"), 0, 100_000, 0)),
    stopOnLeave: () => Boolean(settings.get("stopOnLeave") ?? true),
    followChannelSwitch: () => Boolean(settings.get("followChannelSwitch") ?? true),
    dependencyInstall: () => String(settings.get("dependencyInstall") ?? ""),
    ffmpegDownloadUrl: () => String(settings.get("ffmpegDownloadUrl") ?? ""),
    ffmpegDownloadSha256: () => String(settings.get("ffmpegDownloadSha256") ?? ""),
    ffprobeDownloadUrl: () => String(settings.get("ffprobeDownloadUrl") ?? ""),
    ffprobeDownloadSha256: () => String(settings.get("ffprobeDownloadSha256") ?? ""),
    clearInstallGate: () => {
      const setter = (settings as unknown as { set?: (key: string, value: string) => void }).set;
      try {
        setter?.call(settings, "dependencyInstall", "");
      } catch {
        // the admin can clear the gate by hand
      }
    },
    ffmpegTimeoutMin: () => timeoutMinutes,
  };
}

/**
 * Builds the S2 runtime: registry, manager, action deps and the voice event
 * handlers. Split from onLoad so a test can call it with a fake context.
 */
export async function createRuntime(
  ctx: PluginContext<CastMateContract>,
  options: {
    maxStreams: () => number;
    ffmpegPath: () => string;
    allowedRoleIds?: () => string[];
    maxBitrateKbps?: () => number;
    stopOnLeave?: () => boolean;
    followChannelSwitch?: () => boolean;
    mediaMtx?: MediaMtxConfig;
  },
): Promise<CastMateRuntime> {
  const mediaMtx = options.mediaMtx ?? resolveMediaMtxConfig();
  const registry = new StreamRegistry(options.maxStreams);
  const presence = new PresenceBook();
  const allowedNow = () => options.allowedRoleIds?.() ?? [];
  const stopOnLeave = () => options.stopOnLeave?.() ?? true;
  const followSwitch = () => options.followChannelSwitch?.() ?? true;
  const leaveTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // Streaming into a channel is a Share Screen: ask the host's permission
  // system (global + channel override) instead of deciding from roles.
  const canShareScreen = async (userId: number, channelId: number): Promise<boolean> => {
    const perms = (ctx as unknown as {
      permissions?: {
        userCan?: (userId: number, permission: unknown) => Promise<boolean>;
        userCanInChannel?: (userId: number, channelId: number, permission: unknown) => Promise<boolean>;
      };
    }).permissions;
    if (!perms?.userCan) return true;
    try {
      if (!(await perms.userCan(userId, "SHARE_SCREEN"))) return false;
      if (typeof perms.userCanInChannel === "function") {
        return await perms.userCanInChannel(userId, channelId, "SHARE_SCREEN");
      }
      return true;
    } catch (err) {
      ctx.logger.debug(`[sharkord-castmate] permission check failed: ${String(err)}`);
      return true;
    }
  };

  // Publish auth hook: the ingest sidecar asks here before accepting a publish.
  const httpApi = (ctx as unknown as {
    http?: { post?: (path: string, handler: (req: unknown, res: unknown) => void | Promise<void>) => void };
  }).http;
  httpApi?.post?.(
    "/mediamtx-auth",
    createMediamtxAuthHandler(ctx.dataPath, (message) => ctx.logger.log(`[sharkord-castmate] ${message}`)) as never,
  );

  const channelIdForUser = async (userId: number): Promise<number | undefined> => {
    for (const channel of await ctx.channels.list()) {
      let state: { users: Array<{ userId: number }> };
      try {
        state = ctx.voice.getState(channel.id);
      } catch {
        // The channel is listed but has no live voice runtime: nobody can be
        // in voice there, and the host throws for the state read. That is an
        // expected condition (the `status` action reports it as voiceReady
        // false), so it is skipped quietly instead of failing the lookup.
        continue;
      }
      if (state.users.some((u) => u.userId === userId)) return channel.id;
    }
    return undefined;
  };

  const managerDeps: StreamManagerDeps = {
    logger: ctx.logger,
    dataPath: ctx.dataPath,
    mediaMtx,
    registry,
    listActivePaths,
    // The bridge needs a real process: ffmpeg. Until this was wired the chain
    // died at "No process spawner available." after the codec check passed.
    spawn: hostSpawn,
    findRegistrationByPath: async (path) => {
      const store = await loadStore(ctx.dataPath);
      const reg = Object.values(store.users).find((r) => r.path === path);
      return reg ? { userId: reg.userId, secretHash: reg.secretHash } : undefined;
    },
    voice: ctx.voice as never,
    ffmpegPath: options.ffmpegPath(),
    maxStreams: options.maxStreams,
    channelIdForUser,
    presence,
    logEvent: (userId, message, isError) => addStreamLog(userId, message, isError),
    maxBitrateKbps: options.maxBitrateKbps,
    canStream: canShareScreen,
    channelMembers: (channelId: number): number[] => {
      try {
        const state = ctx.voice.getState(channelId) as { users?: Array<{ userId: number }> };
        return (state.users ?? []).map((u) => u.userId);
      } catch {
        // No live voice runtime: nobody is present either.
        return [];
      }
    },
    notify: {
      // Live ping only when MediaMTX really reports a publisher, and never for
      // a stream the role rule hides.
      onLive: async (entry) => {
        const streamer = await ctx.users.get(entry.userId);
        const roles = streamer?.roleIds ?? [];
        const allowed = allowedNow();
        if (isRestrictionActive(allowed) && !isAllowedByRoles(roles, allowed)) {
          ctx.logger.debug(`[sharkord-castmate] no live ping for ${entry.path}: streamer is not in the allowed roles`);
          return;
        }
        let label = `channel ${entry.channelId}`;
        try {
          const channel = await ctx.channels.get(entry.channelId);
          if (channel) label = `#${channel.name}`;
        } catch {
          // Channel name is optional; the ping goes out without it.
        }
        await ctx.messages.send(
          entry.channelId,
          buildStartPing(streamer?.name ?? `user ${entry.userId}`, label),
          { previews: false },
        );
      },
      onStopped: async (entry, stats) => {
        const streamer = await ctx.users.get(entry.userId);
        const names = await Promise.all(
          stats.viewerIds.map(async (id) => (await ctx.users.get(id))?.name ?? `user ${id}`),
        );
        await ctx.messages.send(
          entry.channelId,
          buildStopSummary({
            streamerName: streamer?.name ?? `user ${entry.userId}`,
            durationMs: Date.now() - stats.startedAt,
            peakViewers: stats.peakViewers,
            viewerNames: names,
          }),
          { previews: false },
        );
      },
    },
  };
  const manager = new StreamManager(managerDeps);

  const actionDeps: ActionDeps = {
    manager,
    mediaMtx,
    logger: ctx.logger,
    channelIdForUser,
    pathForUser: async (userId) => {
      const store = await loadStore(ctx.dataPath);
      return Object.values(store.users).find((r) => r.userId === userId)?.path;
    },
    displayName: async (userId) => (await ctx.users.get(userId))?.name ?? `user ${userId}`,
    isMediaMtxReachable: async () => {
      const { paths, error } = await listActivePaths(mediaMtx);
      return error === undefined && paths.length >= 0;
    },
    // "Is OBS pushing right now?" - asked of MediaMTX, not of our own bookkeeping.
    isPathReady: async (path: string) => {
      const { paths, error } = await listActivePaths(mediaMtx);
      return error === undefined && paths.some((p) => p.name === path);
    },
    roleIds: async (userId) => (await ctx.users.get(userId))?.roleIds ?? [],
    allowedRoleIds: allowedNow,
    quality: (userId) => getQuality(ctx.dataPath, userId),
    log: (userId) => getStreamLog(userId),
    blocked: (userId) => getStreamBlock(userId),
    maxBitrateKbps: options.maxBitrateKbps,
    canShareScreen,
  };

  const unsubscribers: Array<() => void> = [];
  unsubscribers.push(
    ctx.events.on("voice:runtime_initialized", ({ channelId }) => {
      manager.onRuntimeInitialized(channelId);
    }),
    ctx.events.on("voice:runtime_closed", ({ channelId }) => {
      void manager.onRuntimeClosed(channelId).catch((err: unknown) => {
        ctx.logger.error(`[sharkord-castmate] cleanup after runtime close failed: ${String(err)}`);
      });
    }),
    ctx.events.on("user:joined_voice", ({ userId, channelId }: { userId: number; channelId: number }) => {
      for (const entry of registry.listChannel(channelId)) {
        presence.addViewer(entry.path, userId, entry.userId);
      }
      // A switch arrives as leave + join: cancel the pending stop.
      const pending = leaveTimers.get(userId);
      if (pending) {
        clearTimeout(pending);
        leaveTimers.delete(userId);
      }
      const own = registry.ownerStream(userId);
      if (!own || own.channelId === channelId) return;
      if (!followSwitch()) return;
      void (async () => {
        const allowed = await canShareScreen(userId, channelId).catch(() => false);
        if (!allowed) {
          addStreamLog(userId, "Stream ended: you cannot stream in the voice channel you moved to.", true);
          await manager.stopByPath(own.path, "channel switch");
          return;
        }
        const moved = await manager.moveToChannel(own.path, userId, channelId);
        if (!moved.ok) addStreamLog(userId, `Stream could not move: ${moved.message}`, true);
      })();
    }),
    ctx.events.on("user:left_voice", ({ userId, channelId }: { userId: number; channelId: number }) => {
      for (const entry of registry.listChannel(channelId)) {
        presence.removeViewer(entry.path, userId);
      }
      const own = registry.ownerStream(userId);
      if (!own || own.channelId !== channelId) return;
      if (!stopOnLeave()) return;
      if (followSwitch()) {
        // Grace window: a channel switch looks like leave + join.
        const timer = setTimeout(() => {
          leaveTimers.delete(userId);
          const current = registry.ownerStream(userId);
          if (current && current.channelId === channelId) {
            void manager.stopByPath(current.path, "streamer left voice");
          }
        }, 5000);
        (timer as { unref?: () => void }).unref?.();
        leaveTimers.set(userId, timer);
        return;
      }
      void manager.stopByPath(own.path, "streamer left voice");
    }),
    ctx.events.on("user:kicked", ({ userId }: { userId: number }) => {
      void manager.stopForUser(userId, "streamer left");
    }),
    ctx.events.on("user:banned", ({ userId }: { userId: number }) => {
      void manager.stopForUser(userId, "streamer left");
    }),
    ctx.events.on("user:deleted", ({ userId }: { userId: number }) => {
      void manager.stopForUser(userId, "streamer deleted");
      clearStreamLog(userId);
    }),
  );

  // Role restriction also refuses the voice join while a restricted stream is
  // shown in that channel (when the host offers the hook).
  const hooks = ctx.hooks as
    | {
        onBeforeVoiceJoin?: (handler: (input: {
          channelId: number;
          userId: number;
          movedByModerator: boolean;
        }) => Promise<{ reject: string } | undefined>) => unknown;
      }
    | undefined;
  if (hooks?.onBeforeVoiceJoin) {
    hooks.onBeforeVoiceJoin(async ({ channelId, userId, movedByModerator }) => {
      const allowed = allowedNow();
      if (!isRestrictionActive(allowed)) return undefined;
      const user = await ctx.users.get(userId);
      return joinRejection({
        allowedRoleIds: allowed,
        userRoleIds: user?.roleIds ?? [],
        streamsInChannel: registry.listChannel(channelId).length,
        movedByModerator,
      });
    });
  }

  return { deps: createDeps(ctx), actionDeps, manager, registry, unsubscribers };
}

export async function onLoad(ctx: PluginContext<CastMateContract>): Promise<void> {
  // The host publishes a plugin's UI only when the plugin asks for it: this call
  // fills pluginsWithUi, and GET /plugin-components filters on that set. Without
  // it the client never fetches our bundle and the whole UI is dead weight.
  ctx.ui.enable();

  const deps = createDeps(ctx);

  const settings = await registerSettings(ctx);
  const runtime = await createRuntime(ctx, {
    maxStreams: settings.maxStreams,
    ffmpegPath: settings.ffmpegPath,
    allowedRoleIds: settings.allowedRoleIds,
    maxBitrateKbps: settings.maxBitrateKbps,
    stopOnLeave: settings.stopOnLeave,
    followChannelSwitch: settings.followChannelSwitch,
  });
  // `/castmate-status` must answer the same truth as the card: a path that is
  // only ingesting is not live. The manager owns that knowledge, so it is
  // handed to the command deps before anything registers (commands are
  // registered after the runtime exists).
  deps.isBridged = (path: string) => runtime.manager.isBridged(path);
  deps.ffmpegPath = () => settings.ffmpegPath();
  deps.installGate = () => settings.dependencyInstall();
  deps.clearInstallGate = () => settings.clearInstallGate();
  deps.onSecretRotated = async (_userId, path) => {
    await runtime.manager.stopByPath(path, "secret rotated");
    const result = await kickActiveConnections(deps.mediaMtx, path).catch(() => ({ kicked: 0 }));
    if (result.kicked > 0) {
      ctx.logger.log(`[sharkord-castmate] dropped ${result.kicked} active publisher(s) after secret rotation`);
    }
  };
  deps.ensureFfmpeg = async () => {
    const result = await installFfmpeg({
      dataPath: ctx.dataPath,
      url: settings.ffmpegDownloadUrl(),
      sha256: settings.ffmpegDownloadSha256(),
      timeoutMs: settings.ffmpegTimeoutMin() * 60_000,
    });
    if (result.ok) {
      runtime.manager.setFfmpegPath(result.path);
      const probe = await installFfprobe({
        dataPath: ctx.dataPath,
        url: settings.ffprobeDownloadUrl(),
        sha256: settings.ffprobeDownloadSha256(),
        timeoutMs: settings.ffmpegTimeoutMin() * 60_000,
      }).catch(() => ({ ok: false as const, message: "ffprobe install failed" }));
      if (!probe.ok) ctx.logger.error(`[sharkord-castmate] ${probe.message}`);
    }
    return result;
  };
  registerCommands(ctx, deps);

  registerStreamCommands(ctx, runtime.actionDeps);
  registerActions(ctx, runtime.actionDeps);
  // Provision ffmpeg in the background when none is usable: the first stream
  // must not fail just because the image ships without it.
  if (!probeFfmpeg(settings.ffmpegPath()).ok) {
    if (isInstallArmed(settings.dependencyInstall())) {
      void deps.ensureFfmpeg().then((result) => {
        if (result.ok) {
          settings.clearInstallGate();
          ctx.logger.log("[sharkord-castmate] ffmpeg installed into the plugin data directory");
        } else {
          ctx.logger.error(`[sharkord-castmate] ffmpeg install failed: ${result.message}`);
        }
      });
    } else {
      ctx.logger.log("[sharkord-castmate] ffmpeg fehlt; dependencyInstall auf \"install\" setzen und /castmate-install-deps ausfuehren (oder ffmpeg nach bin/ legen).");
    }
  }
  // Self-healing before the first tick: a previous instance (or a crash) can
  // leave ffmpeg bridges behind. They keep holding the same MediaMTX paths, so
  // the poller bridges again - two streams, two tiles, and the client loses its
  // producer every few seconds ("two tiles streamed briefly"). Kill them first.
  await killOrphanBridges(deps.mediaMtx);

  runtime.manager.startPolling();
  // The ingest config lists registered paths only; a failure here must not
  // stop the plugin (CMATE-026).
  try {
    const store = await loadStore(ctx.dataPath);
    await writeIngestConfig(ctx.dataPath, Object.values(store.users));
  } catch (err) {
    ctx.logger.error(`[sharkord-castmate] could not write ingest config: ${String(err)}`);
  }

  ctx.logger.log("CastMate loaded (S2: streams, MediaMTX ingest, voice bridge)");
}

export async function onUnload(ctx: UnloadPluginContext): Promise<void> {
  // S2 keeps a poll timer, ffmpeg processes, producers, transports and voice
  // streams open; the runtime's shutdown closes them (CMATE-041).
  await shutdownRuntime();
  ctx.logger.log("CastMate unloaded");
}

/**
 * onUnload holds no reference to the runtime (the host calls it with a
 * smaller context), so the last created runtime is shut down here. One
 * plugin instance per process, so a single slot is enough.
 */
let currentRuntime: CastMateRuntime | null = null;

/** Sets the runtime onUnload will shut down; called by onLoad. */
export function setCurrentRuntime(runtime: CastMateRuntime): void {
  currentRuntime = runtime;
}

async function shutdownRuntime(): Promise<void> {
  const runtime = currentRuntime;
  currentRuntime = null;
  if (!runtime) return;
  for (const off of runtime.unsubscribers) {
    try {
      off();
    } catch {
      // the host removes handlers on unload anyway
    }
  }
  await runtime.manager.shutdown();
}
