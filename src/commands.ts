/**
 * Command handlers (S1).
 *
 * Every handler is a pure-ish function over its dependencies (dataPath,
 * settings, clock, MediaMTX probe) so tests can call it without the host.
 * commands.ts registers them against ctx.commands.
 *
 * Secret rules:
 * - the plaintext secret appears ONLY in the answer of castmate-regenerate,
 *   which is registered with `ephemeral: true`;
 * - castmate-me only says whether a secret exists.
 */

import { getRegistration, issueSecret, revokeAll, revokeOwnSecret, revokeUser } from "./registration";
import { displayPath, rtmpUrl, srtUrl } from "./paths";
import { probeMediaMtx } from "./platform";
import type { MediaMtxConfig, MediaMtxProbe } from "./types";
import { MANAGE_PLUGINS } from "./types";

export interface HandlerDeps {
  dataPath: string;
  mediaMtx: MediaMtxConfig;
  /** Resolves a user's display name; falls back to "user" when unknown. */
  displayName: (userId: number) => Promise<string>;
  /** Injectable for tests: replaces the real MediaMTX probe. */
  probe?: (config: MediaMtxConfig, registeredPaths: string[]) => Promise<MediaMtxProbe>;
  now?: () => number;
  /** Checks a permission (ctx.permissions.userCan); injected by commands.ts. */
  hasPermission: (userId: number, permission: string) => Promise<boolean>;
  /**
   * True when the path is currently bridged into a voice channel.
   *
   * Optional: without it a status answer stays honest ("ingest only") instead
   * of claiming a live stream it cannot verify.
   */
  isBridged?: (path: string) => boolean;
}

/** castmate-me: path + secret existence, never the secret itself. */
export async function handleMe(deps: HandlerDeps, userId: number): Promise<string> {
  const reg = await getRegistration(deps.dataPath, userId);
  if (!reg) {
    return [
      "CastMate: not registered yet.",
      "Run /castmate-regenerate to create your stream path and secret.",
    ].join("\n");
  }
  return [
    `CastMate stream path: ${displayPath(reg.path)}`,
    `Secret: ${reg.secretHash ? "set (regenerate to see a new one)" : "none (revoked - run /castmate-regenerate)"}`,
    `OBS RTMP server: ${rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, reg.path)}`,
    `OBS SRT URL: ${srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, reg.path)}`,
  ].join("\n");
}

/**
 * castmate-regenerate: issues a (new) secret and returns it once.
 * The command registration sets ephemeral: true, so this answer is private.
 */
export async function handleRegenerate(deps: HandlerDeps, userId: number): Promise<string> {
  const { registration, secret } = await issueSecret({
    dataPath: deps.dataPath,
    userId,
    displayName: () => deps.displayName(userId),
    now: deps.now,
  });
  return [
    `CastMate credentials for ${displayPath(registration.path)}`,
    `RTMP publish: ${rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, registration.path)}`,
    `SRT publish:  ${srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, registration.path)}`,
    `Secret: ${secret}`,
    "",
    "Store it now - it is shown only this once and cannot be recovered.",
  ].join("\n");
}

/** castmate-revoke: revokes the caller's own secret, keeps the path. */
export async function handleRevoke(deps: HandlerDeps, userId: number): Promise<string> {
  const revoked = await revokeOwnSecret(deps.dataPath, userId);
  if (!revoked) return "CastMate: nothing to revoke - no active secret for you.";
  return "CastMate: your secret has been revoked. The stream path stays; /castmate-regenerate issues a new secret.";
}

/** castmate-status: own path + MediaMTX reachability + auth warnings. */
export async function handleStatus(deps: HandlerDeps, userId: number): Promise<string> {
  const reg = await getRegistration(deps.dataPath, userId);
  const registered = reg ? [reg.path] : [];
  const probe = await (deps.probe ?? probeMediaMtx)(deps.mediaMtx, registered);

  const lines: string[] = [`CastMate status`];
  lines.push(`Your path: ${reg ? displayPath(reg.path) : "not registered"}`);
  lines.push(`Secret: ${reg?.secretHash ? "set" : "none"}`);

  if (!probe.reachable) {
    lines.push(`MediaMTX: unreachable (${probe.error})`);
    return lines.join("\n");
  }
  lines.push("MediaMTX: reachable");
  lines.push(`Per-path auth: ${probe.authPerPath ? "ok" : "NOT verified"}`);
  for (const warning of probe.warnings) lines.push(`WARNING: ${warning}`);
  if (reg) {
    // "live" belongs to the channel, not to the ingest: MediaMTX can hold a
    // path ready for a publisher that nobody watches or bridges.
    const bridged = deps.isBridged?.(reg.path) ?? false;
    const ingesting = probe.activePaths.includes(reg.path);
    lines.push(
      bridged
        ? "Your stream: live in your voice channel"
        : ingesting
          ? "Your stream: ingest only - not in a channel (run /castmate-watch inside the voice channel)"
          : "Your stream: offline (no publisher on your path)",
    );
  }
  return lines.join("\n");
}

/**
 * castmate-revoke-all: MANAGE_PLUGINS only.
 * `confirm` must be true; the permission check is done here (not only via
 * `requires`) so the rule is testable and holds for any caller.
 */
export async function handleRevokeAll(
  deps: HandlerDeps,
  userId: number,
  args: { confirm?: boolean },
): Promise<string> {
  if (!(await deps.hasPermission(userId, MANAGE_PLUGINS))) {
    return "CastMate: /castmate-revoke-all requires the MANAGE_PLUGINS permission.";
  }
  if (args.confirm !== true) {
    return "CastMate: this revokes every registration. Re-run with confirm:true.";
  }
  const count = await revokeAll(deps.dataPath);
  return count === 0
    ? "CastMate: no registrations to revoke."
    : `CastMate: revoked ${count} registration(s).`;
}

/** castmate-revoke-user: admin variant, MANAGE_PLUGINS only. */
export async function handleRevokeUser(
  deps: HandlerDeps,
  invokerId: number,
  targetUserId: number,
): Promise<string> {
  if (!(await deps.hasPermission(invokerId, MANAGE_PLUGINS))) {
    return "CastMate: revoking another user requires the MANAGE_PLUGINS permission.";
  }
  const removed = await revokeUser(deps.dataPath, targetUserId);
  return removed
    ? `CastMate: registration of user ${targetUserId} revoked.`
    : `CastMate: user ${targetUserId} had no registration.`;
}
