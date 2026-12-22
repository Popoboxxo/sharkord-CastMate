/**
 * Persistence of registrations (S1).
 *
 * Everything lives under ctx.dataPath (survives plugin updates), never under
 * ctx.path. The store file is written with mode 0600 and replaced atomically
 * (write temp file, fsync-free rename) so a crash cannot leave half JSON.
 *
 * Secrets are stored as SHA-256 hashes only (see secrets.ts).
 */

import { chmod, mkdir, open, readFile, rename } from "fs/promises";
import { join } from "path";
import type { Registration, RegistrationStore } from "../types";

export const STORE_FILE = "registrations.json";
export const STORE_MODE = 0o600;
export const DIR_MODE = 0o700;

export function storePath(dataPath: string): string {
  return join(dataPath, STORE_FILE);
}

function emptyStore(): RegistrationStore {
  return { version: 1, users: {} };
}

/** Reads the store; a missing or corrupt file yields an empty store. */
export async function loadStore(dataPath: string): Promise<RegistrationStore> {
  try {
    const raw = await readFile(storePath(dataPath), "utf-8");
    const parsed = JSON.parse(raw) as Partial<RegistrationStore>;
    if (parsed?.version !== 1 || typeof parsed.users !== "object" || parsed.users === null) {
      return emptyStore();
    }
    return { version: 1, users: parsed.users };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ENOENT") return emptyStore();
    // Corrupt JSON: do not silently overwrite on next save without a trace.
    throw new Error(`registration store unreadable (${storePath(dataPath)}): ${String(err)}`);
  }
}

/**
 * Persists the store atomically with 0600. The directory is created 0700.
 * The temp file carries the final mode from creation on (open with mode),
 * so the secret hash is never world-readable, not even briefly.
 */
export async function saveStore(dataPath: string, store: RegistrationStore): Promise<void> {
  await mkdir(dataPath, { recursive: true, mode: DIR_MODE });
  const finalPath = storePath(dataPath);
  const tmpPath = `${finalPath}.tmp-${process.pid}-${Date.now()}`;

  const handle = await open(tmpPath, "w", STORE_MODE);
  try {
    await handle.writeFile(JSON.stringify(store, null, 2) + "\n", "utf-8");
  } finally {
    await handle.close();
  }
  // open() mode is subject to umask; enforce exactly 0600.
  await chmod(tmpPath, STORE_MODE);
  await rename(tmpPath, finalPath);
  await chmod(finalPath, STORE_MODE);
}

export function getUser(store: RegistrationStore, userId: number): Registration | undefined {
  return store.users[String(userId)];
}

export function putUser(store: RegistrationStore, registration: Registration): void {
  store.users[String(registration.userId)] = registration;
}

export function removeUser(store: RegistrationStore, userId: number): boolean {
  const key = String(userId);
  if (!(key in store.users)) return false;
  delete store.users[key];
  return true;
}

export function listUsers(store: RegistrationStore): Registration[] {
  return Object.values(store.users).sort((a, b) => a.userId - b.userId);
}

/**
 * Makes sure `live/<userId>-<slug>` is unique: if another user already holds
 * that exact path, a numeric suffix is appended to the slug.
 */
export function uniqueSlug(store: RegistrationStore, userId: number, baseSlug: string): string {
  const taken = new Set(
    Object.values(store.users)
      .filter((r) => r.userId !== userId)
      .map((r) => r.path),
  );
  let slug = baseSlug;
  let n = 2;
  while (taken.has(`live/${userId}-${slug}`)) {
    slug = `${baseSlug}-${n}`;
    n++;
  }
  return slug;
}
