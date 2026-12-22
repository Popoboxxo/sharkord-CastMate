import { describe, expect, it } from "bun:test";
import { stat } from "fs/promises";
import { loadStore, saveStore, storePath, uniqueSlug, STORE_FILE } from "../../src/services/store";
import { makeTempDataPath } from "../helpers/temp-data";

describe("store persistence", () => {
  it("starts empty when no file exists", async () => {
    const store = await loadStore(makeTempDataPath());
    expect(store.version).toBe(1);
    expect(store.users).toEqual({});
  });

  it("survives a restart: saved data is read back by a fresh load", async () => {
    const dataPath = makeTempDataPath();
    await saveStore(dataPath, {
      version: 1,
      users: {
        "5": {
          userId: 5,
          path: "live/5-alice",
          slug: "alice",
          displayName: "Alice",
          createdAt: 1,
          secretUpdatedAt: 2,
          secretHash: "a".repeat(64),
        },
      },
    });
    // A new process would call loadStore on the same directory:
    const reloaded = await loadStore(dataPath);
    expect(reloaded.users["5"]?.path).toBe("live/5-alice");
    expect(reloaded.users["5"]?.secretHash).toBe("a".repeat(64));
  });

  it("writes the store file with mode 0600", async () => {
    const dataPath = makeTempDataPath();
    await saveStore(dataPath, { version: 1, users: {} });
    const info = await stat(storePath(dataPath));
    expect(info.mode & 0o777).toBe(0o600);
    expect(storePath(dataPath).endsWith(STORE_FILE)).toBe(true);
  });

  it("does not leak a temp file next to the store", async () => {
    const dataPath = makeTempDataPath();
    await saveStore(dataPath, { version: 1, users: {} });
    const files = Array.from(new Bun.Glob("*").scanSync(dataPath));
    expect(files).toEqual([STORE_FILE]);
  });

  it("rejects a corrupt file instead of silently starting empty", async () => {
    const dataPath = makeTempDataPath();
    await Bun.write(storePath(dataPath), "{ not json");
    expect(loadStore(dataPath)).rejects.toThrow(/unreadable/);
  });

  it("creates the data directory when it does not exist yet", async () => {
    const dataPath = `${makeTempDataPath()}/nested/deeper`;
    await saveStore(dataPath, { version: 1, users: {} });
    const info = await stat(dataPath);
    expect(info.isDirectory()).toBe(true);
  });
});

describe("uniqueSlug", () => {
  it("returns the base slug when free", () => {
    expect(uniqueSlug({ version: 1, users: {} }, 1, "alice")).toBe("alice");
  });

  it("suffixes when another user already holds the path", () => {
    const store = {
      version: 1 as const,
      users: {
        "2": {
          userId: 2,
          path: "live/1-alice",
          slug: "alice",
          displayName: "Alice",
          createdAt: 0,
          secretUpdatedAt: null,
          secretHash: null,
        },
      },
    };
    expect(uniqueSlug(store, 1, "alice")).toBe("alice-2");
  });

  it("ignores the user's own existing entry (stable on re-register)", () => {
    const store = {
      version: 1 as const,
      users: {
        "1": {
          userId: 1,
          path: "live/1-alice",
          slug: "alice",
          displayName: "Alice",
          createdAt: 0,
          secretUpdatedAt: null,
          secretHash: null,
        },
      },
    };
    expect(uniqueSlug(store, 1, "alice")).toBe("alice");
  });
});
