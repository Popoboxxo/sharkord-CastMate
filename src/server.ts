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
import { buildStatus, startStream, stopStream, type ActionDeps } from "./actions";
import {
  handleMe,
  handleRegenerate,
  handleRevoke,
  handleRevokeAll,
  handleRevokeUser,
  handleStatus,
  type HandlerDeps,
} from "./commands";
import { writeIngestConfig } from "./ingest-config";
import { buildStartPing, buildStopSummary, formatDuration } from "./notify";
import { resolveMediaMtxConfig } from "./platform";
import { listActivePaths, patchPathConfig } from "./platform";
import { PresenceBook } from "./presence";
import { isAllowedByRoles, isRestrictionActive, joinRejection, parseAllowedRoleIds } from "./roles";
import { loadStore } from "./store";
import { StreamRegistry } from "./stream-registry";
import { StreamManager, type StreamManagerDeps } from "./stream-manager";
import { MANAGE_PLUGINS, type CastMateContract, type MediaMtxConfig } from "./types";

/** Default cap when the setting is missing (CMATE-015). */
const DEFAULT_MAX_STREAMS = 6;

/** Auto-stop after this many minutes without ingest; 0 disables it (S3). */
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 5;

/** Everything onLoad builds once and hands to actions, events and unload. */
export interface CastMateRuntime {
  deps: HandlerDeps;
  actionDeps: ActionDeps;
  manager: StreamManager;
  registry: StreamRegistry;
  presence: PresenceBook;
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

  // Aliase aus stream-with-friends (0.4.2): /stream-* steckt in den Köpfen.
  // Sie rufen dieselben Funktionen wie die castmate-* Befehle - kein zweiter
  // Implementierungsweg, damit sich beide garantiert gleich verhalten.
  ctx.commands.register({
    name: "stream-start",
    description: "Start your stream (alias of castmate-watch).",
    args: [
      { name: "path", description: "MediaMTX path (default: your own)", type: "string", required: false },
    ],
    ephemeral: true,
    executes: async (invoker, args) => {
      const message = await startStream(actionDeps, invoker.userId, args.path);
      const snapshot = await buildStatus(actionDeps, invoker.userId);
      return snapshot.publish
        ? `${message}\nRTMP URL: ${snapshot.publish.rtmp}`
        : message;
    },
  });

  ctx.commands.register({
    name: "stream-stop",
    description: "Stop your own stream (alias of castmate-stop).",
    ephemeral: true,
    executes: async (invoker) => stopStream(actionDeps, invoker.userId),
  });

  ctx.commands.register({
    name: "stream-info",
    description: "Show active streams in this channel (alias of castmate-status).",
    ephemeral: true,
    executes: async (invoker) => {
      const snapshot = await buildStatus(actionDeps, invoker.userId);
      if (snapshot.streams.length === 0) return "No active streams in this channel.";
      return snapshot.streams
        .map(
          (stream) =>
            `📺 ${stream.displayName} — ${stream.viewers} viewer(s) (streamer not counted) — ` +
            `peak ${stream.peakViewers} — live for ${formatDuration(stream.durationSeconds * 1000)}`,
        )
        .join("\n");
    },
  });
}

/** Registers the S2 actions the client slots call (CMATE-048: three args). */
export function registerActions(ctx: PluginContext<CastMateContract>, actionDeps: ActionDeps): void {
  ctx.actions.register({
    name: "status",
    description: "CastMate status for the calling user.",
    executes: async (invoker) => buildStatus(actionDeps, invoker.userId),
  });
  ctx.actions.register({
    name: "start",
    description: "Start bridging your ingest into your voice channel.",
    executes: async (invoker, payload) => startStream(actionDeps, invoker.userId, payload?.path),
  });
  ctx.actions.register({
    name: "stop",
    description: "Stop your own stream.",
    executes: async (invoker) => stopStream(actionDeps, invoker.userId),
  });
  ctx.actions.register({
    name: "paths",
    description: "Your RTMP/SRT publish URLs (no secret).",
    executes: async (invoker) => {
      const snapshot = await buildStatus(actionDeps, invoker.userId);
      return snapshot.publish ?? null;
    },
  });
}

/** The settings every S2 deployment reads (CMATE-015/049). */
export async function registerSettings(
  ctx: PluginContext<CastMateContract>,
): Promise<{
  maxStreams: () => number;
  ffmpegPath: () => string;
  idleTimeoutMinutes: () => number;
  allowedRoleIds: () => string[];
}> {
  const settings = await ctx.settings.register([
    {
      key: "maxStreams",
      name: "Max streams per voice channel",
      description: "How many CastMate streams can run in one voice channel at once.",
      type: "number" as const,
      defaultValue: DEFAULT_MAX_STREAMS,
    },
    {
      key: "ffmpegPath",
      name: "ffmpeg binary",
      description: "Path to ffmpeg used for the -c copy bridge.",
      type: "string" as const,
      defaultValue: "ffmpeg",
    },
    {
      key: "pollIntervalMs",
      name: "MediaMTX poll interval (ms)",
      description: "How often the plugin asks MediaMTX which paths are live.",
      type: "number" as const,
      defaultValue: 4000,
    },
    {
      key: "idleTimeoutMinutes",
      name: "Auto-stop after idle minutes",
      description:
        "Stops a stream after this many minutes without MediaMTX ingest (0 disables the timeout).",
      type: "number" as const,
      defaultValue: DEFAULT_IDLE_TIMEOUT_MINUTES,
    },
    {
      key: "defaultProtocol",
      name: "Default ingest protocol",
      description: "Protocol suggested to streamers.",
      type: "enum" as const,
      defaultValue: "rtmp",
      options: [
        { value: "rtmp", label: "RTMP (universal)" },
        { value: "srt", label: "SRT (unstable networks)" },
      ],
    },
    {
      key: "allowedRoleIds",
      name: "Restrict streams to roles",
      description:
        "Comma separated role ids. Empty means everyone sees the streams; when set, only members of these roles see them and non-members are refused the voice join.",
      type: "string" as const,
      defaultValue: "",
    },
  ]);
  return {
    maxStreams: () => Number(settings.get("maxStreams") ?? DEFAULT_MAX_STREAMS),
    ffmpegPath: () => String(settings.get("ffmpegPath") ?? "ffmpeg"),
    idleTimeoutMinutes: () =>
      Number(settings.get("idleTimeoutMinutes") ?? DEFAULT_IDLE_TIMEOUT_MINUTES),
    allowedRoleIds: () => parseAllowedRoleIds(settings.get("allowedRoleIds") ?? ""),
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
    idleTimeoutMinutes?: () => number;
    allowedRoleIds?: () => string[];
    mediaMtx?: MediaMtxConfig;
  },
): Promise<CastMateRuntime> {
  const mediaMtx = options.mediaMtx ?? resolveMediaMtxConfig();
  const registry = new StreamRegistry(options.maxStreams);
  const presence = new PresenceBook();
  const allowedRoleIds = () => options.allowedRoleIds?.() ?? [];
  const allowedNow = allowedRoleIds;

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
    patchPathConfig,
    findRegistrationByPath: async (path) => {
      const store = await loadStore(ctx.dataPath);
      const reg = Object.values(store.users).find((r) => r.path === path);
      return reg ? { userId: reg.userId, secretHash: reg.secretHash } : undefined;
    },
    voice: ctx.voice,
    ffmpegPath: options.ffmpegPath(),
    maxStreams: options.maxStreams,
    idleTimeoutMinutes: options.idleTimeoutMinutes,
    channelIdForUser,
    presence,
    channelMembers: (channelId: number): number[] => {
      try {
        const state = ctx.voice.getState(channelId) as { users?: Array<{ userId: number }> };
        return (state.users ?? []).map((u) => u.userId);
      } catch {
        // Kein Voice-Runtime: dann ist auch niemand anwesend.
        return [];
      }
    },
    notify: {
      // Live-Ping: nur wenn MediaMTX einen Publisher meldet (der Manager ruft
      // das genau dann), und nie für einen Stream, den die Rollen-Regel verbirgt.
      onLive: async (entry) => {
        const streamer = await ctx.users.get(entry.userId);
        const roles = streamer?.roleIds ?? [];
        const allowed = allowedNow();
        if (isRestrictionActive(allowed) && !isAllowedByRoles(roles, allowed)) {
          ctx.logger.debug(
            `CastMate: no live ping for ${entry.path}: streamer is not in the allowed roles`,
          );
          return;
        }
        let label = `channel ${entry.channelId}`;
        try {
          const channel = await ctx.channels.get(entry.channelId);
          if (channel) label = `#${channel.name}`;
        } catch {
          // Kanalname ist Kür: der Ping geht auch ohne ihn raus.
        }
        await ctx.messages.send(
          entry.channelId,
          buildStartPing(streamer?.name ?? `user ${entry.userId}`, label),
          { previews: false },
        );
      },
      // Abschlussbilanz: Dauer, Peak und wer zugesehen hat.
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
      const { error } = await listActivePaths(mediaMtx);
      return error === undefined;
    },
    listActivePaths: () => listActivePaths(mediaMtx),
    idleTimeoutMinutes: options.idleTimeoutMinutes,
    roleIds: async (userId) => (await ctx.users.get(userId))?.roleIds ?? [],
    allowedRoleIds: allowedNow,
  };

  const unsubscribers: Array<() => void> = [];
  unsubscribers.push(
    ctx.events.on("voice:runtime_initialized", ({ channelId }) => {
      manager.onRuntimeInitialized(channelId);
    }),
    ctx.events.on("voice:runtime_closed", ({ channelId }) => {
      void manager.onRuntimeClosed(channelId).catch((err: unknown) => {
        ctx.logger.error(`CastMate: cleanup after runtime close failed: ${String(err)}`);
      });
    }),
    // Anwesenheitszählung (Port aus stream-with-friends): wer den Kanal
    // betritt oder verlässt, zählt für jeden Stream dort.
    ctx.events.on("user:joined_voice", ({ userId, channelId }: { userId: number; channelId: number }) => {
      for (const entry of registry.listChannel(channelId)) {
        presence.addViewer(entry.path, userId, entry.userId);
      }
    }),
    ctx.events.on("user:left_voice", ({ userId, channelId }: { userId: number; channelId: number }) => {
      for (const entry of registry.listChannel(channelId)) {
        presence.removeViewer(entry.path, userId);
      }
    }),
  );

  // Rollen-Beschränkung beim Kanal-Join (Port aus stream-with-friends): wer
  // einen Kanal mit einem für seine Rollen unsichtbaren Stream betreten will,
  // wird abgewiesen. Eine Moderator-Verschiebung bleibt frei.
  //
  // Der Hook ist optional: fehlt er (älterer Host, Test-Doubles), läuft das
  // Plugin weiter und die Beschränkung bleibt auf die Sichtbarkeit begrenzt -
  // das wird geloggt, damit es nicht still passiert.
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
      const decision = joinRejection({
        allowedRoleIds: allowed,
        userRoleIds: user?.roleIds ?? [],
        streamsInChannel: registry.listChannel(channelId).length,
        movedByModerator,
      });
      if (decision) {
        ctx.logger.debug(
          `CastMate: user ${userId} refused voice join to ${channelId}: stream restricted to roles ${allowed.join(",")}`,
        );
      }
      return decision;
    });
  } else {
    ctx.logger.debug(
      "CastMate: no onBeforeVoiceJoin hook - role restriction only hides streams, it cannot refuse a join",
    );
  }

  return { deps: createDeps(ctx), actionDeps, manager, registry, presence, unsubscribers };
}

export async function onLoad(ctx: PluginContext<CastMateContract>): Promise<void> {
  // The host publishes a plugin's UI only when the plugin asks for it: this call
  // fills pluginsWithUi, and GET /plugin-components filters on that set. Without
  // it the client never fetches our bundle and the whole UI is dead weight.
  ctx.ui.enable();

  const deps = createDeps(ctx);
  registerCommands(ctx, deps);

  const settings = await registerSettings(ctx);
  const runtime = await createRuntime(ctx, {
    maxStreams: settings.maxStreams,
    ffmpegPath: settings.ffmpegPath,
    idleTimeoutMinutes: settings.idleTimeoutMinutes,
    allowedRoleIds: settings.allowedRoleIds,
  });
  setCurrentRuntime(runtime);
  registerStreamCommands(ctx, runtime.actionDeps);
  registerActions(ctx, runtime.actionDeps);
  runtime.manager.startPolling();

  // The ingest config lists registered paths only; a failure here must not
  // stop the plugin (CMATE-026).
  try {
    const store = await loadStore(ctx.dataPath);
    await writeIngestConfig(ctx.dataPath, Object.values(store.users));
  } catch (err) {
    ctx.logger.error(`CastMate: could not write ingest config: ${String(err)}`);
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
