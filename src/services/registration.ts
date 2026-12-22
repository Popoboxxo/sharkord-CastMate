/**
 * Per-user registration + secret lifecycle (S1).
 *
 * Functions take an explicit dataPath instead of a PluginContext so they are
 * testable without the host. Commands (commands.ts) glue them to the SDK.
 */

import { loadStore, putUser, removeUser, saveStore, uniqueSlug, getUser } from "./store";
import { buildStreamPath, slugify } from "./paths";
import { generateSecret, hashSecret } from "./secrets";
import type { Registration } from "../types";

type MaybePromise<T> = T | Promise<T>;

export interface RegisterOptions {
  dataPath: string;
  userId: number;
  /** Display name; only used to derive the slug at first registration. */
  displayName: string | (() => MaybePromise<string>);
  now?: () => number;
}
export interface IssuedSecret {
  registration: Registration;
  /** The plaintext secret. Returned exactly once, never persisted. */
  secret: string;
}

/**
 * Registers a user if needed and (re)issues a secret.
 *
 * - First call: derives the slug from the display name, stores it, creates a
 *   secret.
 * - Later calls: keeps path and slug, replaces the secret.
 * - A revoked registration keeps its path and gets a new secret.
 */
export async function issueSecret(options: RegisterOptions): Promise<IssuedSecret> {
  const now = options.now ?? Date.now;
  const store = await loadStore(options.dataPath);
  const existing = getUser(store, options.userId);

  let registration: Registration;
  if (existing) {
    registration = existing;
  } else {
    const displayName =
      typeof options.displayName === "function" ? await options.displayName() : options.displayName;
    const slug = uniqueSlug(store, options.userId, slugify(displayName));
    registration = {
      userId: options.userId,
      path: buildStreamPath(options.userId, slug),
      slug,
      displayName,
      createdAt: now(),
      secretUpdatedAt: null,
      secretHash: null,
    };
  }

  const secret = generateSecret();
  registration = {
    ...registration,
    secretHash: await hashSecret(secret),
    secretUpdatedAt: now(),
  };
  putUser(store, registration);
  await saveStore(options.dataPath, store);
  return { registration, secret };
}

/** Removes the secret but keeps path and slug (the user can regenerate). */
export async function revokeOwnSecret(dataPath: string, userId: number): Promise<boolean> {
  const store = await loadStore(dataPath);
  const existing = getUser(store, userId);
  if (!existing || !existing.secretHash) return false;
  putUser(store, { ...existing, secretHash: null, secretUpdatedAt: null });
  await saveStore(dataPath, store);
  return true;
}

/** Removes the whole registration (path becomes invalid for that user). */
export async function revokeUser(dataPath: string, userId: number): Promise<boolean> {
  const store = await loadStore(dataPath);
  if (!removeUser(store, userId)) return false;
  await saveStore(dataPath, store);
  return true;
}

/** Removes every registration; returns how many were removed. */
export async function revokeAll(dataPath: string): Promise<number> {
  const store = await loadStore(dataPath);
  const count = Object.keys(store.users).length;
  if (count === 0) return 0;
  await saveStore(dataPath, { version: 1, users: {} });
  return count;
}

/** Reads one registration without touching it. */
export async function getRegistration(
  dataPath: string,
  userId: number,
): Promise<Registration | undefined> {
  return getUser(await loadStore(dataPath), userId);
}
