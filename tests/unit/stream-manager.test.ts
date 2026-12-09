/**
 * Stream manager: start/stop flow against a fake voice API.
 *
 * The fake mimics the host contract that matters here: getRouter and
 * createWebRtcTransport throw when the channel has no voice runtime, and the
 * router hands out a PlainTransport whose tuple has a local port.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import type { SpawnFn } from "../../src/bridge";
import { StreamRegistry } from "../../src/stream-registry";
import {
  StreamManager,
  type PlainTransportLike,
  type ProducerLike,
  type RouterLike,
  type StreamManagerDeps,
  type VoiceApi,
} from "../../src/stream-manager";

interface FakeMedia {
  closed: string[];
  spawnCalls: string[][];
}

function fakeVoice(options: {
  hasRuntime: Set<number>;
  log?: FakeMedia;
}): { voice: VoiceApi; media: FakeMedia } {
  const media: FakeMedia = { closed: [], spawnCalls: [] };
  const producers: ProducerLike[] = [];

  const makeRouter = (): RouterLike => ({
    rtpCapabilities: {},
    createPlainTransport: async () => {
      const plain: PlainTransportLike = {
        id: "plain-1",
        tuple: { localPort: 40000, localAddress: "127.0.0.1" },
        connect: async () => {},
        produce: async () => {
          const producer: ProducerLike = {
            id: `prod-${producers.length}`,
            kind: "video",
            close: () => media.closed.push(`producer-${producers.length}`),
            observer: { on: () => {} },
          };
          producers.push(producer);
          return producer;
        },
        close: () => media.closed.push("plain"),
      };
      return plain;
    },
  });

  const voice: VoiceApi = {
    createWebRtcTransport: async (channelId) => {
      if (!options.hasRuntime.has(channelId)) {
        throw new Error(`Voice runtime not found for channel ID ${channelId}`);
      }
      return {};
    },
    getRouter: (channelId) => {
      if (!options.hasRuntime.has(channelId)) {
        throw new Error(`Voice runtime not found for channel ID ${channelId}`);
      }
      return makeRouter();
    },
    createStream: () => {
      return {
        streamId: 55,
        remove: () => media.closed.push("stream"),
      };
    },
    getListenInfo: () => ({ ip: "127.0.0.1", announcedAddress: undefined }),
  };
  return { voice, media };
}

function fakeSpawn(media: FakeMedia): SpawnFn {
  return (cmd) => {
    media.spawnCalls.push(cmd);
    let resolveExit: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    return {
      pid: 999,
      kill: () => resolveExit(0),
      exited,
      stderr: null,
    };
  };
}

function makeManager(overrides: Partial<StreamManagerDeps> = {}) {
  const { voice, media } = fakeVoice({ hasRuntime: new Set([10]) });
  const logs: string[] = [];
  const maxStreams = overrides.maxStreams;
  const registry = new StreamRegistry(maxStreams);
  const deps: StreamManagerDeps = {
    logger: {
      log: (m) => logs.push(String(m)),
      debug: () => {},
      error: (m) => logs.push(`ERROR ${m}`),
    },
    dataPath: "/tmp/castmate",
    mediaMtx: { apiUrl: "http://127.0.0.1:9997", publishHost: "host", rtmpPort: 1935, srtPort: 8890 },
    registry,
    listActivePaths: async () => ({ paths: [] }),
    findRegistrationByPath: async () => ({ userId: 1, secretHash: null }),
    voice,
    spawn: fakeSpawn(media),
    channelIdForUser: async () => 10,
    ...overrides,
  };
  return { manager: new StreamManager(deps), registry, media, logs, deps };
}

describe("StreamManager.startForPath", () => {
  it("starts a stream: ffmpeg spawned with -c copy, voice stream created, registry filled", async () => {
    const { manager, registry, media } = makeManager({ listActivePaths: async () => ({ paths: [{ name: "live/1-a", source: "publisher" }] }) });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(true);
    expect(registry.has("live/1-a")).toBe(true);
    expect(registry.get("live/1-a")?.streamId).toBe(55);
    expect(registry.get("live/1-a")?.processId).toBe(999);
    expect(media.spawnCalls.length).toBe(1);
    expect(media.spawnCalls[0]).toContain("-c");
    expect(media.spawnCalls[0]![media.spawnCalls[0]!.indexOf("-c") + 1]).toBe("copy");
  });

  it("without a MediaMTX path claims nothing live and names the OBS URL and key", async () => {
    const { manager, registry, media } = makeManager({ listActivePaths: async () => ({ paths: [] }) });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not-live");
      expect(result.message).toContain("no live ingest");
      expect(result.message).toContain("rtmp://host:1935/live/1-a");
      expect(result.message).toContain("stream key: /live/1-a");
      expect(result.message).toContain("Connect OBS");
    }
    // Nothing bridged, nothing registered: no optimistic state.
    expect(registry.has("live/1-a")).toBe(false);
    expect(media.spawnCalls.length).toBe(0);
  });

  it("a path that goes away stops being live: the next start refuses again", async () => {
    let active = ["live/1-a"];
    const { manager } = makeManager({
      listActivePaths: async () => ({ paths: active.map((name) => ({ name, source: "publisher" })) }),
    });
    expect((await manager.startForPath("live/1-a", 1, "manual")).ok).toBe(true);
    await manager.stopByPath("live/1-a");
    active = [];
    const second = await manager.startForPath("live/1-a", 1, "manual");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("not-live");
  });

  it("a failing MediaMTX API is reported as unverifiable, not as live", async () => {
    const { manager, registry } = makeManager({
      listActivePaths: async () => ({ paths: [], error: "connection refused" }),
    });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not-live");
      expect(result.message).toContain("connection refused");
      expect(result.message).toContain("rtmp://host:1935/live/1-a");
    }
    expect(registry.has("live/1-a")).toBe(false);
  });

  it("PATCHes the path as publisher when it is missing and starts once it is live", async () => {
    let patched = false;
    const patches: Array<{ path: string; values: Record<string, unknown> }> = [];
    const { manager } = makeManager({
      listActivePaths: async () => (patched ? { paths: [{ name: "live/1-a", source: "publisher" }] } : { paths: [] }),
      patchPathConfig: async (_cfg, path, values) => {
        patches.push({ path, values });
        patched = true;
        return { ok: true };
      },
    });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(true);
    expect(patches).toEqual([{ path: "live/1-a", values: { source: "publisher" } }]);
  });

  it("reports a failed PATCH with its error instead of assuming the path exists", async () => {
    const { manager, registry } = makeManager({
      listActivePaths: async () => ({ paths: [] }),
      patchPathConfig: async () => ({ ok: false, error: "PATCH live/1-a -> HTTP 500" }),
    });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not-live");
      expect(result.message).toContain("HTTP 500");
    }
    expect(registry.has("live/1-a")).toBe(false);
  });

  it("without a voice channel answers with a message instead of throwing (CMATE-016)", async () => {
    const { manager, registry } = makeManager({ channelIdForUser: async () => undefined });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("no-voice");
      expect(result.message).toContain("voice channel");
    }
    expect(registry.has("live/1-a")).toBe(false);
  });

  it("treats a throwing createWebRtcTransport as a normal condition (CMATE-017/018)", async () => {
    const { manager, registry } = makeManager({
      channelIdForUser: async () => 99,
      listActivePaths: async () => ({ paths: [{ name: "live/1-a", source: "publisher" }] }),
    });
    const result = await manager.startForPath("live/1-a", 1, "manual");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no-voice");
    expect(registry.has("live/1-a")).toBe(false);
  });

  it("enforces the per-channel limit (CMATE-015)", async () => {
    const { manager, registry } = makeManager({
      maxStreams: () => 1,
      listActivePaths: async () => ({
        paths: [
          { name: "live/1-a", source: "publisher" },
          { name: "live/2-b", source: "publisher" },
        ],
      }),
    });
    expect((await manager.startForPath("live/1-a", 1, "manual")).ok).toBe(true);
    const second = await manager.startForPath("live/2-b", 2, "manual");
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("limit");
      expect(second.message).toContain("limit of 1");
    }
    expect(registry.countForChannel(10)).toBe(1);
  });

  it("refuses a second stream for the same user", async () => {
    const { manager } = makeManager({
      listActivePaths: async () => ({
        paths: [
          { name: "live/1-a", source: "publisher" },
          { name: "live/1-b", source: "publisher" },
        ],
      }),
    });
    expect((await manager.startForPath("live/1-a", 1, "manual")).ok).toBe(true);
    const second = await manager.startForPath("live/1-b", 1, "manual");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("duplicate");
  });

  it("is isolated per channel: another channel can still start", async () => {
    const { voice } = fakeVoice({ hasRuntime: new Set([10, 20]) });
    const { manager } = makeManager({
      voice,
      maxStreams: () => 1,
      listActivePaths: async () => ({
        paths: [
          { name: "live/1-a", source: "publisher" },
          { name: "live/2-b", source: "publisher" },
        ],
      }),
    });
    expect((await manager.startForPath("live/1-a", 1, "manual", 10)).ok).toBe(true);
    expect((await manager.startForPath("live/2-b", 2, "manual", 20)).ok).toBe(true);
  });
});

describe("StreamManager.stop", () => {
  const live = { listActivePaths: async () => ({ paths: [{ name: "live/1-a", source: "publisher" }, { name: "live/2-b", source: "publisher" }] }) };

  it("stopByPath closes stream, producers and transport and clears the registry", async () => {
    const { manager, registry, media } = makeManager(live);
    await manager.startForPath("live/1-a", 1, "manual");
    expect(await manager.stopByPath("live/1-a")).toBe(true);
    expect(registry.has("live/1-a")).toBe(false);
    expect(media.closed).toContain("stream");
    expect(media.closed).toContain("plain");
  });

  it("stopForUser finds the caller's stream", async () => {
    const { manager } = makeManager(live);
    await manager.startForPath("live/1-a", 1, "manual");
    expect(await manager.stopForUser(1)).toBe(true);
    expect(await manager.stopForUser(1)).toBe(false);
  });

  it("onRuntimeClosed tears down every stream of that channel only", async () => {
    const { voice } = fakeVoice({ hasRuntime: new Set([10, 20]) });
    const { manager, registry } = makeManager({ voice, ...live });
    await manager.startForPath("live/1-a", 1, "manual", 10);
    await manager.startForPath("live/2-b", 2, "manual", 20);
    expect(await manager.onRuntimeClosed(10)).toBe(1);
    expect(registry.has("live/1-a")).toBe(false);
    expect(registry.has("live/2-b")).toBe(true);
  });

  it("shutdown removes everything and stops polling", async () => {
    const { manager, registry } = makeManager(live);
    await manager.startForPath("live/1-a", 1, "manual");
    manager.startPolling(60_000);
    await manager.shutdown();
    expect(registry.listAll()).toEqual([]);
  });
});

describe("StreamManager.pollOnce", () => {
  function pollDeps(
    active: string[],
    registration: { userId: number; secretHash: string | null } | null = { userId: 1, secretHash: null },
  ) {
    let activePaths = active;
    const { voice } = fakeVoice({ hasRuntime: new Set([10]) });
    const created = makeManager({
      voice,
      findRegistrationByPath: async () => registration ?? undefined,
      listActivePaths: async () => ({ paths: activePaths.map((name) => ({ name, source: "publisher" })) }),
    });
    return { ...created, setActive: (paths: string[]) => (activePaths = paths) };
  }

  it("bridges a registered path that goes live, once", async () => {
    const { manager, registry, media, setActive } = pollDeps(["live/1-a"]);
    await manager.pollOnce();
    await manager.pollOnce();
    expect(registry.has("live/1-a")).toBe(true);
    expect(media.spawnCalls.length).toBe(1);
    setActive([]);
    await manager.pollOnce();
    expect(registry.has("live/1-a")).toBe(false);
  });

  it("ignores unregistered paths", async () => {
    const { manager, registry } = pollDeps(["live/9-unknown"], null);
    await manager.pollOnce();
    expect(registry.listAll()).toEqual([]);
  });

  it("logs a MediaMTX error and keeps running (CMATE-026)", async () => {
    const errors: string[] = [];
    const { manager } = makeManager({
      listActivePaths: async () => ({ paths: [], error: "connection refused" }),
      logger: {
        log: () => {},
        debug: () => {},
        error: (m) => errors.push(String(m)),
      },
    });
    await manager.pollOnce();
    expect(errors.join("\n")).toContain("connection refused");
  });

  it("redacts credentials before they reach the logger", async () => {
    const errors: string[] = [];
    const { manager } = makeManager({
      listActivePaths: async () => ({
        paths: [],
        error: "GET http://user:pass@mediamtx:9997/v3/paths/list?secret=abc123 failed",
      }),
      logger: {
        log: () => {},
        debug: () => {},
        error: (m) => errors.push(String(m)),
      },
    });
    await manager.pollOnce();
    const text = errors.join("\n");
    expect(text).not.toContain("user:pass");
    expect(text).not.toContain("abc123");
    expect(text).toContain("***@");
  });

  it("does not overlap two polls", async () => {
    let calls = 0;
    const { manager } = makeManager({
      listActivePaths: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 20));
        return { paths: [] };
      },
    });
    await Promise.all([manager.pollOnce(), manager.pollOnce()]);
    expect(calls).toBe(1);
  });
});
