/**
 * The three-state truth of the CastMate card.
 *
 * Why this file exists: the card used to light up for any registry row, so a
 * stream that nobody could see still read "Live". MediaMTX keeping a path
 * "ready" for a reconnect-looping publisher prevented the poller from ever
 * tearing the row down. These tests pin the corrected semantics:
 *
 *   live    = a bridge runs and sits in the channel the caller is in
 *   ingest  = MediaMTX has a publisher on the path, nothing is bridged
 *   offline = neither
 *
 * A stale row (other channel, dead bridge) must be dropped, not shown.
 */

import { describe, expect, it } from "bun:test";
import { buildStatus, type ActionDeps } from "../../src/actions/handlers";
import { StreamRegistry } from "../../src/services/stream-registry";
import type { StreamManager } from "../../src/services/stream-manager";

function fakeSetup(options: {
  entry?: { path: string; userId: number; channelId: number; startedAt: number };
  currentChannel?: number;
  bridged?: boolean;
  pathReady?: boolean;
  path?: string;
}) {
  const registry = new StreamRegistry(() => 6);
  if (options.entry) registry.add({ ...options.entry, protocol: "unknown" });

  const manager = {
    registry,
    isBridged: () => options.bridged ?? false,
  } as unknown as StreamManager;

  const deps: ActionDeps = {
    manager,
    mediaMtx: { apiUrl: "http://x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890 },
    channelIdForUser: async () => options.currentChannel,
    pathForUser: async () => options.path ?? options.entry?.path,
    displayName: async (id) => `User ${id}`,
    isMediaMtxReachable: async () => true,
    isPathReady: async () => options.pathReady ?? false,
  };
  return { deps, registry };
}

describe("buildStatus ownState", () => {
  it("is offline when nothing is registered and no path exists", async () => {
    const { deps } = fakeSetup({ currentChannel: 14 });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).toBe("offline");
    expect(s.own).toBeNull();
  });

  it("is ingest when MediaMTX has a publisher but no bridge runs", async () => {
    const { deps } = fakeSetup({ currentChannel: 14, path: "live/1-admin", pathReady: true });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).toBe("ingest");
    expect(s.own).toBeNull();
    expect(s.hint ?? "").toContain("not in this channel");
  });

  it("is live only when the bridge runs in the caller's channel", async () => {
    const { deps } = fakeSetup({
      entry: { path: "live/1-admin", userId: 1, channelId: 14, startedAt: 1 },
      currentChannel: 14,
      bridged: true,
    });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).toBe("live");
    expect(s.own?.path).toBe("live/1-admin");
  });

  it("drops a stale row from another channel instead of claiming live", async () => {
    const { deps, registry } = fakeSetup({
      entry: { path: "live/1-admin", userId: 1, channelId: 13, startedAt: 1 },
      currentChannel: 14,
      bridged: true,
      pathReady: true,
    });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).toBe("ingest");
    expect(s.own).toBeNull();
    // the ghost must be gone, otherwise it blocks the user's next start
    expect(registry.has("live/1-admin")).toBe(false);
  });

  it("drops a row whose bridge is dead even inside the right channel", async () => {
    const { deps, registry } = fakeSetup({
      entry: { path: "live/1-admin", userId: 1, channelId: 14, startedAt: 1 },
      currentChannel: 14,
      bridged: false,
    });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).toBe("offline");
    expect(registry.has("live/1-admin")).toBe(false);
  });

  it("reports offline (not live) when the caller is in no voice channel", async () => {
    const { deps } = fakeSetup({
      entry: { path: "live/1-admin", userId: 1, channelId: 13, startedAt: 1 },
      currentChannel: undefined,
      bridged: true,
    });
    const s = await buildStatus(deps, 1);
    expect(s.ownState).not.toBe("live");
  });
});
