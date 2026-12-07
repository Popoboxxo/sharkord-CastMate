/**
 * CastMate server entry (Plugin-SDK 2, Sharkord v0.0.33).
 *
 * S1 scope: per-user stream paths, secret lifecycle, status. No ffmpeg bridge,
 * no MediaMTX configuration writing.
 *
 * Every command is registered here; the logic lives in ./commands.ts so it is
 * testable without the host.
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import type { Permission, PluginContext, UnloadPluginContext } from "@sharkord/plugin-sdk";
import {
  handleMe,
  handleRegenerate,
  handleRevoke,
  handleRevokeAll,
  handleRevokeUser,
  handleStatus,
  type HandlerDeps,
} from "./commands";
import { resolveMediaMtxConfig } from "./platform";
import { MANAGE_PLUGINS, type CastMateContract } from "./types";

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

export async function onLoad(ctx: PluginContext<CastMateContract>): Promise<void> {
  const deps = createDeps(ctx);
  registerCommands(ctx, deps);
  ctx.logger.log("CastMate loaded (S1: paths, secrets, status)");
}

export function onUnload(ctx: UnloadPluginContext): void {
  // S1 keeps no timers, sockets or file handles open; nothing to clean up.
  ctx.logger.log("CastMate unloaded");
}
