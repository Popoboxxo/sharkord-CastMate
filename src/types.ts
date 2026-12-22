/**
 * Shared types for CastMate (S1 + S2).
 *
 * Credits: Inspiration and base infrastructure by Florian Schumann
 * (florian.schumann@mailbox.org).
 */

import type { Permission } from "@sharkord/plugin-sdk";

/** One registered user: stable path + secret material. */
export interface Registration {
  userId: number;
  /** MediaMTX path without leading slash, e.g. "live/12-alice". */
  path: string;
  /** Slug as computed at registration time; never recomputed. */
  slug: string;
  /** Display name at registration time, for admins reading the file. */
  displayName: string;
  /** Unix ms when first registered. */
  createdAt: number;
  /** Unix ms of the last secret (re)generation, null if revoked. */
  secretUpdatedAt: number | null;
  /**
   * SHA-256 hex of the secret. The plaintext secret is never stored.
   * null means: path exists but no secret (revoked).
   */
  secretHash: string | null;
}

/** What is persisted under ctx.dataPath/registrations.json. */
export interface RegistrationStore {
  version: 1;
  users: Record<string, Registration>;
}

/**
 * MediaMTX settings the plugin only ever READS (it never writes the
 * MediaMTX configuration). Resolution order: env overrides, then settings.
 */
export interface MediaMtxConfig {
  /** Base URL, e.g. http://mediamtx:9997 */
  apiUrl: string;
  /** Optional basic auth for the REST API. */
  apiUser?: string;
  apiPass?: string;
  /** Host OBS connects to, e.g. stream.example.com */
  publishHost: string;
  rtmpPort: number;
  srtPort: number;
  /** WHIP/WebRTC ingest port (MediaMTX webrtcAddress), default 8889. */
  whipPort?: number;
  /** Optional public HLS host for the viewer (defaults to publishHost). */
  hlsHost?: string;
  /** Optional public HLS port for the viewer (defaults to 8888). */
  hlsPort?: number;
}

/** A single path as reported by GET /v3/paths/list of MediaMTX. */
export interface MediaMtxPath {
  name: string;
  ready?: boolean;
  readerCount?: number;
  /**
   * Who publishes on this path.
   *
   * MediaMTX 0.x reported the string "publisher"; 1.x replaced it with an
   * object such as `{ type: "rtmpConn", id: "…" }`. Comparing against the
   * string therefore matched nothing on 1.x, which silently emptied every
   * "is anything publishing?" answer.
   */
  source?: string | { type?: string; id?: string } | null;
  /** Bytes in/out, used for the viewer count heuristic of S2. */
  bytesReceived?: number;
  readers?: number;
}

export interface MediaMtxPathsResponse {
  itemCount?: number;
  pageCount?: number;
  items: MediaMtxPath[];
}

/** Result of probing MediaMTX reachability. */
export type MediaMtxProbe =
  | {
      reachable: true;
      /** true when an `authInternalUsers` entry with pass/user applies. */
      authPerPath: boolean;
      /** Human readable warning lines; empty when nothing is off. */
      warnings: string[];
      activePaths: string[];
    }
  | { reachable: false; error: string };

/**
 * The permission that gates admin commands.
 *
 * Declared as a value here (type-only import of the SDK enum) so modules that
 * only need the constant do not pull the SDK in at runtime: the host provides
 * it, but unit tests and the standalone build must not require it.
 */
export const MANAGE_PLUGINS = "MANAGE_PLUGINS" as Permission;

/**
 * The command contract: args and response of every registered command.
 *
 * A type alias, not an interface: `TCommandContract` is a `Record<...>`, and
 * only type aliases get an implicit index signature that satisfies it.
 */
export type CastMateCommands = {
  "castmate-quality": {
    args: { preset?: string };
    response: string;
  };
  "castmate-log": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-install-deps": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-me": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-regenerate": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-revoke": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-status": {
    args: Record<string, never>;
    response: string;
  };
  "castmate-revoke-user": {
    args: { userId: number };
    response: string;
  };
  "castmate-revoke-all": {
    args: { confirm: boolean };
    response: string;
  };
  /** S2: start watching an active ingest path in a voice channel. */
  "castmate-watch": {
    args: { path?: string };
    response: string;
  };
  /** S2: stop the caller's own stream. */
  "castmate-stop": {
    args: Record<string, never>;
    response: string;
  };
};

/** One stream in the registry: who ingests, where it is bridged, how. */
export interface StreamEntry {
  /** MediaMTX path, e.g. "live/12-alice". */
  path: string;
  /** The registered owner of the path. */
  userId: number;
  /** Voice channel the stream is bridged into. */
  channelId: number;
  /** Ingest protocol the publisher used. */
  protocol: "rtmp" | "srt" | "unknown";
  /** Unix ms when the bridge started. */
  startedAt: number;
  /** Handle of the ffmpeg process feeding the voice router. */
  processId?: number;
  /** Stream id returned by ctx.voice.createStream. */
  streamId?: number;
}

/** Answer of the `status` action, read by every client slot. */
export interface StatusSnapshot {
  /** Voice channel the caller is in, if any. */
  channelId?: number;
  /** Number of streams in that channel. */
  activeStreams: number;
  /** Configured per-channel limit. */
  maxStreams: number;
  /** The caller's own stream, if one is running. */
  own: { path: string; startedAt: number; protocol: StreamEntry["protocol"] } | null;
  /**
   * Three-state truth for the caller's own stream, so the UI never claims a
   * stream nobody can see:
   * - "live"    -> a bridge runs and sits in the caller's current channel,
   * - "ingest"  -> MediaMTX has a publisher on the path, but nothing is
   *                bridged into a channel (OBS is pushing, no one watches),
   * - "offline" -> neither.
   */
  ownState: "offline" | "ingest" | "live";
  /** Every stream in the caller's channel, for the Streams page. */
  streams: Array<{
    path: string;
    userId: number;
    displayName: string;
    protocol: StreamEntry["protocol"];
    startedAt: number;
    viewers: number;
    /** Peak viewer count since start (presence book). */
    peakViewers?: number;
    /** HLS playlist URL for the viewer overlay (MediaMTX HLS port). */
    hlsUrl?: string;
    durationSeconds?: number;
  }>;
  /** MediaMTX reachability, never throws. */
  mediaMtxReachable: boolean;
  /** Human readable hint for the UI when something is off. */
  hint?: string;
  /**
   * Whether the caller's voice channel has a live voice runtime. `false`
   * (with a `channelId` set) means: the user is in a channel, but no voice
   * session is active there - the stream cannot bridge yet.
   */
  voiceReady: boolean;
  /** Settings the user can copy: the client never sees the secret. */
  publish?: { rtmp: string; srt: string; whip?: string; path: string; hlsUrl?: string };
  /** Recent stream events (newest first); the streaming app only shows a generic error. */
  log?: Array<{ at: number; message: string; isError: boolean; count: number }>;
  /** Set while the caller is in a cooldown after a server-enforced stop. */
  blocked?: string;
  /** Configured bitrate ceiling in kbps; 0 = no limit. */
  maxBitrateKbps?: number;
  /** Caller's chosen capture preset + OBS advice values (Quality choice). */
  quality?: {
    preset: "hoch" | "mittel" | "niedrig";
    width: number;
    height: number;
    fps: number;
    videoBitrateKbps: number;
    audioBitrateKbps: number;
  };
}

export type CastMateActions = {
  "castmate:status": { payload: Record<string, never>; response: StatusSnapshot };
  "castmate:start": { payload: { path?: string; protocol?: "rtmp" | "srt" }; response: string };
  "castmate:stop": { payload: Record<string, never>; response: string };
  "castmate:paths": {
    payload: Record<string, never>;
    response: { rtmp: string; srt: string; path: string } | null;
  };
};

export type CastMateContract = {
  commands: CastMateCommands;
  actions: CastMateActions;
};
