/**
 * Shared types for CastMate (S1).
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
}

/** A single path as reported by GET /v3/paths/list of MediaMTX. */
export interface MediaMtxPath {
  name: string;
  ready?: boolean;
  readerCount?: number;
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
};

export type CastMateContract = {
  commands: CastMateCommands;
};
