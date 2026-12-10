/**
 * Actions: what the client slots call. The status answer must never carry a
 * secret (R6): only paths, counts and reachability.
 */

import { describe, expect, it } from "bun:test";
import { buildStatus, startStream, stopStream, type ActionDeps } from "../../src/actions";
import { issueSecret } from "../../src/registration";
import { StreamRegistry } from "../../src/stream-registry";
import { StreamManager } from "../../src/stream-manager";
import { makeTempDataPath } from "../helpers/temp-data";

async function deps(overrides: Partial<ActionDeps> = {}): Promise<ActionDeps> {
  const dataPath = makeTempDataPath();
  const registry = new StreamRegistry(() => 6);
  const manager = new StreamManager({
    logger: { log: () => {}, debug: () => {}, error: () => {} },
    dataPath,
    mediaMtx: { apiUrl: "http://x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890 },
    registry,
    listActivePaths: async () => ({ paths: [] }),
    findRegistrationByPath: async () => undefined,
    voice: {
      createWebRtcTransport: async () => ({}),
      getRouter: () => ({
        rtpCapabilities: {},
        createPlainTransport: async () => ({
          id: "p",
          tuple: { localPort: 40000 },
          connect: async () => {},
          produce: async () => ({ id: "x", kind: "video", close: () => {}, observer: { on: () => {} } }),
          close: () => {},
        }),
      }),
      createStream: () => ({ streamId: 1, remove: () => {} }),
      getListenInfo: () => ({ ip: "127.0.0.1", announcedAddress: undefined }),
      // A live voice runtime is the exception: getState throws otherwise.
      getState: (channelId: number) => {
        if (channelId === 99) throw new Error(`Voice runtime not found for channel ID ${channelId}`);
        return { users: [], externalStreams: {}, activeSince: null };
      },
    },
    spawn: () => ({ pid: 1, kill: () => {}, exited: Promise.resolve(0), stderr: null }),
    channelIdForUser: async () => undefined,
  });
  return {
    manager,
    mediaMtx: { apiUrl: "http://x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890 },
    channelIdForUser: async () => undefined,
    pathForUser: async () => undefined,
    displayName: async (id) => `User ${id}`,
    isMediaMtxReachable: async () => true,
    ...overrides,
  };
}

describe("buildStatus", () => {
  it("carries no secret, only the publish urls of the own path", async () => {
    const d = await deps();
    const { registration, secret } = await issueSecret({
      dataPath: (d.manager as unknown as { deps: { dataPath: string } }).deps.dataPath,
      userId: 3,
      displayName: async () => "Alice",
    });
    d.pathForUser = async () => registration.path;
    const status = await buildStatus(d, 3);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(registration.secretHash ?? "no-hash");
    expect(status.publish?.rtmp).toBe("rtmp://stream.local:1935/live/3-alice");
    expect(status.publish?.srt).toContain("srt://stream.local:8890?streamid=publish:live/3-alice");
    expect(status.publish?.path).toBe("/live/3-alice");
  });

  it("hints at the missing voice channel and lists nothing", async () => {
    const status = await buildStatus(await deps(), 1);
    expect(status.channelId).toBeUndefined();
    expect(status.voiceReady).toBe(false);
    expect(status.activeStreams).toBe(0);
    expect(status.maxStreams).toBe(6);
    expect(status.streams).toEqual([]);
    expect(status.own).toBeNull();
    expect(status.hint).toContain("voice channel");
  });

  it("reports an idle voice runtime as a state, not an error (channel present, no runtime)", async () => {
    const debug: string[] = [];
    const errors: string[] = [];
    const d = await deps({
      channelIdForUser: async () => 99,
      logger: {
        log: () => {},
        debug: (m) => debug.push(String(m)),
        error: (m) => errors.push(String(m)),
      },
    });
    const status = await buildStatus(d, 1);
    expect(status.channelId).toBe(99);
    expect(status.voiceReady).toBe(false);
    expect(status.hint).toContain("idle");
    // The expected condition is a debug line; it must never be an error.
    expect(errors).toEqual([]);
    expect(debug.join("\n")).toContain("no voice runtime for channel 99");
  });

  it("reports voiceReady when the channel has a live runtime", async () => {
    const status = await buildStatus(await deps({ channelIdForUser: async () => 10 }), 1);
    expect(status.voiceReady).toBe(true);
    expect(status.hint).toBeUndefined();
  });

  it("hints at MediaMTX when the ingest sidecar is unreachable", async () => {
    const d = await deps({ channelIdForUser: async () => 10, isMediaMtxReachable: async () => false });
    const status = await buildStatus(d, 1);
    expect(status.mediaMtxReachable).toBe(false);
    expect(status.hint).toContain("MediaMTX");
  });

  it("lists the streams of the caller's channel with names", async () => {
    const d = await deps({ channelIdForUser: async () => 10 });
    d.manager.registry.add({
      path: "live/2-bob",
      userId: 2,
      channelId: 10,
      protocol: "rtmp",
      startedAt: 5,
    });
    const status = await buildStatus(d, 1);
    expect(status.activeStreams).toBe(1);
    expect(status.streams[0]?.displayName).toBe("User 2");
    expect(status.streams[0]?.protocol).toBe("rtmp");
  });

  it("never shows a stream as live that MediaMTX does not report (same truth as start)", async () => {
    const d = await deps({
      channelIdForUser: async () => 10,
      listActivePaths: async () => ({ paths: [] }),
    });
    d.manager.registry.add({
      path: "live/1-a",
      userId: 1,
      channelId: 10,
      protocol: "rtmp",
      startedAt: 5,
    });
    const status = await buildStatus(d, 1);
    expect(status.own).toBeNull();
    expect(status.activeStreams).toBe(0);
    expect(status.streams).toEqual([]);
    expect(status.hint).toContain("not connected");
  });

  it("shows the stream as live once MediaMTX reports the path", async () => {
    const d = await deps({
      channelIdForUser: async () => 10,
      listActivePaths: async () => ({ paths: [{ name: "live/1-a" }] }),
    });
    d.manager.registry.add({
      path: "live/1-a",
      userId: 1,
      channelId: 10,
      protocol: "rtmp",
      startedAt: 5,
    });
    const status = await buildStatus(d, 1);
    expect(status.own?.path).toBe("live/1-a");
    expect(status.activeStreams).toBe(1);
    expect(status.hint).toBeUndefined();
  });

  it("keeps the registry view when MediaMTX is unreachable (nothing to compare)", async () => {
    const d = await deps({
      channelIdForUser: async () => 10,
      listActivePaths: async () => ({ paths: [], error: "connection refused" }),
    });
    d.manager.registry.add({
      path: "live/1-a",
      userId: 1,
      channelId: 10,
      protocol: "rtmp",
      startedAt: 5,
    });
    const status = await buildStatus(d, 1);
    expect(status.own?.path).toBe("live/1-a");
  });

  it("gives every stream the HLS URL of its path for the viewer (no secret in it)", async () => {
    const d = await deps({
      channelIdForUser: async () => 10,
      listActivePaths: async () => ({ paths: [{ name: "live/2-bob" }] }),
    });
    d.manager.registry.add({
      path: "live/2-bob",
      userId: 2,
      channelId: 10,
      protocol: "rtmp",
      startedAt: 5,
    });
    const status = await buildStatus(d, 1);
    expect(status.streams[0]?.hlsUrl).toBe("http://stream.local:8888/live/2-bob/index.m3u8");
  });

  it("uses hlsHost and hlsPort when configured", async () => {
    const d = await deps({
      channelIdForUser: async () => 10,
      mediaMtx: { apiUrl: "http://x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890, hlsHost: "https://edge.local", hlsPort: 9443 },
      listActivePaths: async () => ({ paths: [{ name: "live/1-a" }] }),
    });
    d.manager.registry.add({ path: "live/1-a", userId: 1, channelId: 10, protocol: "srt", startedAt: 5 });
    const status = await buildStatus(d, 1);
    expect(status.streams[0]?.hlsUrl).toBe("https://edge.local:9443/live/1-a/index.m3u8");
  });

  it("reports the idle timeout in the snapshot", async () => {
    const d = await deps({ idleTimeoutMinutes: () => 5 });
    expect((await buildStatus(d, 1)).idleTimeoutMinutes).toBe(5);
  });

  it("defaults the idle timeout to 0 when the plugin does not provide one", async () => {
    expect((await buildStatus(await deps(), 1)).idleTimeoutMinutes).toBe(0);
  });
});

describe("startStream / stopStream", () => {
  it("explains the missing registration instead of failing", async () => {
    expect(await startStream(await deps(), 1)).toContain("castmate-regenerate");
  });

  it("start without voice channel answers with a message, not a throw (CMATE-016)", async () => {
    const d = await deps({ pathForUser: async () => "live/1-a" });
    const answer = await startStream(d, 1);
    expect(answer).toContain("voice channel");
    expect(d.manager.registry.has("live/1-a")).toBe(false);
  });

  it("start without an OBS ingest answers with the OBS URL instead of going live", async () => {
    const d = await deps({ pathForUser: async () => "live/1-a", channelIdForUser: async () => 10 });
    const answer = await startStream(d, 1);
    expect(answer).toContain("rtmp://stream.local:1935/live/1-a");
    expect(d.manager.registry.has("live/1-a")).toBe(false);
  });

  it("stop without a stream is a plain answer", async () => {
    expect(await stopStream(await deps(), 1)).toContain("no running stream");
  });
});
