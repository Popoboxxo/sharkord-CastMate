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

import { getRegistration, issueSecret, revokeAll, revokeOwnSecret, revokeUser } from "../services/registration";
import { authQuery, streamKeyWithAuth } from "../services/auth";
import { isInstallArmed, probeFfmpeg } from "../services/dependency-install";
import { getStreamLog } from "../services/stream-log";
import { displayPath, rtmpUrl, srtUrl, whipUrl } from "../services/paths";
import { probeMediaMtx } from "../services/platform";
import type { MediaMtxConfig, MediaMtxProbe } from "../types";
import { MANAGE_PLUGINS } from "../types";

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
  /** Called after a new secret was issued: stop the bridge and kick the publisher. */
  onSecretRotated?: (userId: number, path: string) => Promise<void>;
  /** ffmpeg lookup for /castmate-install-deps. */
  ffmpegPath?: () => string;
  /** Ensures a usable ffmpeg (installs the pinned build when missing). */
  ensureFfmpeg?: () => Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  /** Current value of the `dependencyInstall` gate setting. */
  installGate?: () => string;
  /** Clears the gate after a successful install. */
  clearInstallGate?: () => void;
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
    `OBS WHIP URL: ${whipUrl(deps.mediaMtx.publishHost, deps.mediaMtx.whipPort, reg.path)}?user=...&pass=... (auth parameters - shown once by /castmate-regenerate)`,
    `OBS stream key: ${reg.path.split("/").pop() ?? reg.path}?user=...&pass=... (auth parameters - shown once by /castmate-regenerate)`,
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
  // The old stream key must stop working before a new one is handed out:
  // stop the local bridge and drop the publisher still holding a session.
  try {
    await deps.onSecretRotated?.(userId, registration.path);
  } catch {
    // A failed kick must not hide the fresh credentials.
  }
  const slug = registration.path.split("/").pop() ?? registration.path;
  return [
    `CastMate credentials for ${displayPath(registration.path)}`,
    `OBS server: rtmp://${deps.mediaMtx.publishHost}:${deps.mediaMtx.rtmpPort}/live`,
    `OBS stream key: ${streamKeyWithAuth(slug, registration.path, secret)}`,
    `RTMP publish: ${rtmpUrl(deps.mediaMtx.publishHost, deps.mediaMtx.rtmpPort, registration.path)}`,
    `SRT publish:  ${srtUrl(deps.mediaMtx.publishHost, deps.mediaMtx.srtPort, registration.path)}`,
    `WHIP publish: ${whipUrl(deps.mediaMtx.publishHost, deps.mediaMtx.whipPort, registration.path)}${authQuery(registration.path, secret)}`,
    `Secret: ${secret}`,
    "",
    "Store it now - it is shown only this once and cannot be recovered.",
    "Regenerating invalidates the previous stream key and disconnects an active publisher.",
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

/** castmate-log: the caller's recent stream events (start, stop, errors). */
export async function handleLog(userId: number): Promise<string> {
  const entries = getStreamLog(userId);
  if (entries.length === 0) return "CastMate: no stream events yet.";
  const lines = entries.slice(0, 15).map((entry) => {
    const time = new Date(entry.at).toISOString().slice(11, 19);
    const suffix = entry.count > 1 ? ` (x${entry.count})` : "";
    return `${time} ${entry.isError ? "ERROR" : "INFO"} ${entry.message}${suffix}`;
  });
  return ["CastMate stream log (newest first):", ...lines].join("\n");
}

export const CASTMATE_INSTALL_GATE_HELP =
  'Nicht entsperrt: In den Plugin-Einstellungen das Feld "Dependencies installieren (Freigabe)" ' +
  '(dependencyInstall) auf "install" setzen, dann /castmate-install-deps erneut ausfuehren. Die empfohlene ' +
  "Download-URL und der SHA-256-Wert sind dort bereits hinterlegt.";

/** castmate-install-deps: check ffmpeg; install the pinned static build when missing (gated). */
export async function handleFfmpeg(deps: HandlerDeps, userId: number): Promise<string> {
  const allowed = await deps.hasPermission(Number(userId), "MANAGE_PLUGINS").catch(() => false);
  if (!allowed) return "You do not have access to this command.";
  if (!isInstallArmed(deps.installGate?.())) return CASTMATE_INSTALL_GATE_HELP;
  const bin = deps.ffmpegPath?.() ?? "ffmpeg";
  const probe = probeFfmpeg(bin);
  if (probe.ok) {
    deps.clearInstallGate?.();
    return `ffmpeg available: ${bin}\n${probe.version}`;
  }
  if (!deps.ensureFfmpeg) return probe.message;
  const result = await deps.ensureFfmpeg();
  if (!result.ok) return `ffmpeg install failed: ${result.message}`;
  deps.clearInstallGate?.();
  const after = probeFfmpeg(result.path);
  return after.ok
    ? `ffmpeg installed: ${result.path}\n${after.version}`
    : `ffmpeg installed at ${result.path} (version check failed)`;
}
