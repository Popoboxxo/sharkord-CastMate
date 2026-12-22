import { describe, expect, it } from "bun:test";
import { stat } from "fs/promises";
import {
  getRegistration,
  issueSecret,
  revokeAll,
  revokeOwnSecret,
  revokeUser,
} from "../../src/services/registration";
import { verifySecret } from "../../src/services/secrets";
import { loadStore, storePath } from "../../src/services/store";
import { makeTempDataPath } from "../helpers/temp-data";

const displayName = async () => "Max Mustermann";

describe("issueSecret", () => {
  it("registers a user with a deterministic path from id + slug", async () => {
    const dataPath = makeTempDataPath();
    const { registration } = await issueSecret({ dataPath, userId: 12, displayName });
    expect(registration.path).toBe("live/12-max-mustermann");
    expect(registration.slug).toBe("max-mustermann");
    expect(registration.displayName).toBe("Max Mustermann");
  });

  it("keeps the path when the display name changes later", async () => {
    const dataPath = makeTempDataPath();
    const first = await issueSecret({ dataPath, userId: 7, displayName: async () => "Alice" });
    const renamed = await issueSecret({ dataPath, userId: 7, displayName: async () => "Alice Neu" });
    expect(renamed.registration.path).toBe(first.registration.path);
    expect(renamed.registration.slug).toBe("alice");
  });

  it("never stores the plaintext secret, only its hash", async () => {
    const dataPath = makeTempDataPath();
    const { secret } = await issueSecret({ dataPath, userId: 3, displayName });
    const raw = await Bun.file(storePath(dataPath)).text();
    expect(raw).not.toContain(secret);
    const reg = await getRegistration(dataPath, 3);
    expect(await verifySecret(secret, reg?.secretHash ?? null)).toBe(true);
  });

  it("rotates: a new secret invalidates the old one", async () => {
    const dataPath = makeTempDataPath();
    const old = await issueSecret({ dataPath, userId: 4, displayName });
    const fresh = await issueSecret({ dataPath, userId: 4, displayName });
    expect(fresh.secret).not.toBe(old.secret);
    const reg = await getRegistration(dataPath, 4);
    expect(await verifySecret(old.secret, reg?.secretHash ?? null)).toBe(false);
    expect(await verifySecret(fresh.secret, reg?.secretHash ?? null)).toBe(true);
  });

  it("survives a restart: a fresh load from disk still verifies", async () => {
    const dataPath = makeTempDataPath();
    const { secret, registration } = await issueSecret({ dataPath, userId: 9, displayName });
    // "Restart": read the store from disk again, as a new process would.
    const reloaded = await loadStore(dataPath);
    const reg = reloaded.users["9"];
    expect(reg?.path).toBe(registration.path);
    expect(await verifySecret(secret, reg?.secretHash ?? null)).toBe(true);
  });

  it("writes the store with mode 0600", async () => {
    const dataPath = makeTempDataPath();
    await issueSecret({ dataPath, userId: 1, displayName });
    expect((await stat(storePath(dataPath))).mode & 0o777).toBe(0o600);
  });
});

describe("revoke", () => {
  it("revokeOwnSecret removes access but keeps the path", async () => {
    const dataPath = makeTempDataPath();
    const { secret, registration } = await issueSecret({ dataPath, userId: 5, displayName });
    expect(await revokeOwnSecret(dataPath, 5)).toBe(true);
    const reg = await getRegistration(dataPath, 5);
    expect(reg?.path).toBe(registration.path);
    expect(reg?.secretHash).toBeNull();
    expect(await verifySecret(secret, reg?.secretHash ?? null)).toBe(false);
    // Second revoke is a no-op, not an error.
    expect(await revokeOwnSecret(dataPath, 5)).toBe(false);
  });

  it("revokeUser removes the whole registration", async () => {
    const dataPath = makeTempDataPath();
    await issueSecret({ dataPath, userId: 6, displayName });
    expect(await revokeUser(dataPath, 6)).toBe(true);
    expect(await getRegistration(dataPath, 6)).toBeUndefined();
    expect(await revokeUser(dataPath, 6)).toBe(false);
  });

  it("revokeAll clears every user and reports the count", async () => {
    const dataPath = makeTempDataPath();
    await issueSecret({ dataPath, userId: 1, displayName: async () => "A" });
    await issueSecret({ dataPath, userId: 2, displayName: async () => "B" });
    expect(await revokeAll(dataPath)).toBe(2);
    expect((await loadStore(dataPath)).users).toEqual({});
    expect(await revokeAll(dataPath)).toBe(0);
  });
});
