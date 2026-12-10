/**
 * Port aus stream-with-friends (0.4.2) nach CastMate (0.2.0).
 *
 * Geprüft wird, was den Port ausmacht und was beim Zusammenlegen leicht
 * kaputtgeht: Anwesenheitszählung (Streamer zählt nicht, Rejoin doppelt
 * nicht, Peak bleibt), Rollen-Sichtbarkeit, Ping erst bei echtem Publisher,
 * Bilanz nur nach echtem Lauf.
 */

import { describe, expect, it } from "bun:test";
import { buildStatus, type ActionDeps } from "../../src/actions";
import { buildStartPing, buildStopSummary, formatDuration } from "../../src/notify";
import { PresenceBook } from "../../src/presence";
import { isAllowedByRoles, isRestrictionActive, joinRejection, parseAllowedRoleIds } from "../../src/roles";
import { StreamRegistry } from "../../src/stream-registry";
import { StreamManager, type StreamManagerDeps } from "../../src/stream-manager";
import type { StreamEntry } from "../../src/types";

const entry = (overrides: Partial<StreamEntry> = {}): StreamEntry => ({
  path: "live/12-alice",
  userId: 12,
  channelId: 5,
  protocol: "rtmp",
  startedAt: 1_000,
  ...overrides,
});

const logger = { log: () => {}, debug: () => {}, error: () => {} };

function makeManager(options: {
  paths: Array<{ name: string; source?: string | null; readers?: number }>;
  presence?: PresenceBook;
  onLive?: (e: StreamEntry) => void;
  onStopped?: (e: StreamEntry, stats: { peakViewers: number }) => void;
  entries?: StreamEntry[];
}): { manager: StreamManager; registry: StreamRegistry } {
  const registry = new StreamRegistry(() => 6);
  for (const e of options.entries ?? []) registry.add(e);
  const deps: StreamManagerDeps = {
    logger,
    dataPath: "/tmp",
    mediaMtx: { publishHost: "127.0.0.1", rtmpPort: 1935, srtPort: 8554 } as StreamManagerDeps["mediaMtx"],
    registry,
    listActivePaths: async () => ({ paths: options.paths }),
    findRegistrationByPath: async () => undefined,
    voice: {
      createWebRtcTransport: async () => ({}),
      getRouter: () => ({}) as never,
      getState: () => ({ users: [] }) as never,
      createStream: () => ({ streamId: 1, remove: () => {} }) as never,
    } as never,
    presence: options.presence,
    channelMembers: () => [],
    notify: {
      onLive: options.onLive,
      onStopped: options.onStopped,
    },
    now: () => 5_000,
  };
  return { manager: new StreamManager(deps), registry };
}

describe("PresenceBook", () => {
  it("zählt den Streamer nicht als Zuschauer", () => {
    const book = new PresenceBook();
    book.track("p", 12, [12, 3, 4], 0);
    expect(book.stats("p")?.viewers).toBe(2);
    expect(book.stats("p")?.viewerIds).toEqual([3, 4]);
  });

  it("zählt einen Rejoin nicht doppelt", () => {
    const book = new PresenceBook();
    book.track("p", 12, [], 0);
    book.addViewer("p", 3, 12);
    book.addViewer("p", 3, 12);
    expect(book.stats("p")?.viewers).toBe(1);
  });

  it("behält den Peak, wenn Zuschauer gehen", () => {
    const book = new PresenceBook();
    book.track("p", 12, [], 0);
    book.addViewer("p", 3, 12);
    book.addViewer("p", 4, 12);
    book.addViewer("p", 5, 12);
    book.removeViewer("p", 4);
    book.removeViewer("p", 5);
    expect(book.stats("p")?.viewers).toBe(1);
    expect(book.stats("p")?.peakViewers).toBe(3);
  });

  it("ignoriert Zählungen für unbekannte Pfade und nach drop()", () => {
    const book = new PresenceBook();
    book.addViewer("unbekannt", 3, 12);
    expect(book.stats("unbekannt")).toBeUndefined();

    book.track("p", 12, [3], 0);
    book.drop("p");
    expect(book.has("p")).toBe(false);
    expect(book.stats("p")).toBeUndefined();
  });
});

describe("Rollen-Beschränkung", () => {
  it("zerlegt unsaubere Eingaben", () => {
    expect(parseAllowedRoleIds(" 7, 8 ;9,, 7 ")).toEqual(["7", "8", "9"]);
    expect(parseAllowedRoleIds(7)).toEqual(["7"]);
    expect(parseAllowedRoleIds(null)).toEqual([]);
  });

  it("leere Liste heißt alle, gesetzte Liste filtert", () => {
    expect(isRestrictionActive([])).toBe(false);
    expect(isAllowedByRoles([], [])).toBe(true);
    expect(isAllowedByRoles([3], ["7", "8"])).toBe(false);
    expect(isAllowedByRoles([7], ["7", "8"])).toBe(true);
  });

  it("weist den Join nur bei laufender Beschränkung und fremder Rolle ab", () => {
    const base = { allowedRoleIds: ["7"], userRoleIds: [3], streamsInChannel: 1, movedByModerator: false };
    expect(joinRejection(base)?.reject).toContain("restricted to other roles");

    // ohne Beschränkung
    expect(joinRejection({ ...base, allowedRoleIds: [] })).toBeUndefined();
    // erlaubte Rolle
    expect(joinRejection({ ...base, userRoleIds: [7] })).toBeUndefined();
    // kein Stream im Kanal
    expect(joinRejection({ ...base, streamsInChannel: 0 })).toBeUndefined();
    // Moderator verschiebt jemanden
    expect(joinRejection({ ...base, movedByModerator: true })).toBeUndefined();
  });
});

describe("Texte", () => {
  it("formatiert Dauer kurz", () => {
    expect(formatDuration(58_000)).toBe("58s");
    expect(formatDuration(252_000)).toBe("4m 12s");
    expect(formatDuration(3_780_000)).toBe("1h 3m");
  });

  it("baut den Live-Ping", () => {
    expect(buildStartPing("Alice", "#Gaming")).toBe(
      "🔴 Alice started a stream in #Gaming — join the voice channel to watch.",
    );
  });

  it("baut die Bilanz mit und ohne Zuschauer-Namen", () => {
    const withNames = buildStopSummary({
      streamerName: "Alice",
      durationMs: 252_000,
      peakViewers: 3,
      viewerNames: ["Bob", "Cara"],
    });
    expect(withNames).toContain("ended after 4m 12s");
    expect(withNames).toContain("peak 3 viewer(s)");
    expect(withNames).toContain("Watched by: Bob, Cara");

    const withoutNames = buildStopSummary({
      streamerName: "Alice",
      durationMs: 1_000,
      peakViewers: 0,
    });
    expect(withoutNames).not.toContain("Watched by");
  });
});

describe("Ping erst bei echtem Publisher", () => {
  it("feuert genau einmal, wenn MediaMTX einen Publisher meldet", async () => {
    const presence = new PresenceBook();
    const pings: string[] = [];
    const { manager } = makeManager({
      paths: [{ name: "live/12-alice", source: "publisher" }],
      presence,
      entries: [entry()],
      onLive: (e) => pings.push(e.path),
    });

    await manager.pollOnce();
    await manager.pollOnce();
    await manager.pollOnce();

    expect(pings).toEqual(["live/12-alice"]);
    expect(presence.has("live/12-alice")).toBe(true);
  });

  it("feuert nicht, wenn der Pfad ohne Publisher gemeldet wird", async () => {
    const presence = new PresenceBook();
    let pings = 0;
    const { manager } = makeManager({
      paths: [{ name: "live/12-alice", source: "rtspSession" }],
      presence,
      entries: [entry()],
      onLive: () => pings++,
    });

    await manager.pollOnce();
    expect(pings).toBe(0);
    expect(presence.has("live/12-alice")).toBe(false);
  });
});

describe("Bilanz nur nach echtem Lauf", () => {
  it("meldet Dauer und Peak nach einem echten Stream", async () => {
    const presence = new PresenceBook();
    const summaries: Array<{ peak: number }> = [];
    const { manager } = makeManager({
      paths: [{ name: "live/12-alice", source: "publisher" }],
      presence,
      entries: [entry()],
      onStopped: (_e, stats) => summaries.push({ peak: stats.peakViewers }),
    });

    await manager.pollOnce();
    presence.addViewer("live/12-alice", 3, 12);
    presence.addViewer("live/12-alice", 4, 12);
    await manager.stopByPath("live/12-alice", "test");

    expect(summaries).toEqual([{ peak: 2 }]);
  });

  it("meldet nichts, wenn nie ein Publisher da war", async () => {
    let summaries = 0;
    const { manager } = makeManager({
      paths: [],
      presence: new PresenceBook(),
      entries: [entry()],
      onStopped: () => summaries++,
    });

    await manager.stopByPath("live/12-alice", "test");
    expect(summaries).toBe(0);
  });
});

describe("Sichtbarkeit im Status", () => {
  const baseDeps = (manager: StreamManager, allowed: string[], roles: number[]): ActionDeps => ({
    manager,
    mediaMtx: { publishHost: "127.0.0.1", rtmpPort: 1935, srtPort: 8554 } as ActionDeps["mediaMtx"],
    channelIdForUser: async () => 5,
    pathForUser: async () => "live/12-alice",
    displayName: async (id) => `User ${id}`,
    isMediaMtxReachable: async () => true,
    listActivePaths: async () => ({ paths: [{ name: "live/12-alice", readers: 1 }] }),
    idleTimeoutMinutes: () => 5,
    roleIds: async () => roles,
    allowedRoleIds: () => allowed,
    logger,
  });

  it("zeigt ohne Beschränkung jeden Stream", async () => {
    const { manager } = makeManager({ paths: [{ name: "live/12-alice" }], entries: [entry()] });
    const snapshot = await buildStatus(baseDeps(manager, [], []), 12);
    expect(snapshot.streams).toHaveLength(1);
    expect(snapshot.restricted).toBe(false);
  });

  it("verbirgt den Stream vor fremden Rollen", async () => {
    const { manager } = makeManager({ paths: [{ name: "live/12-alice" }], entries: [entry()] });
    const snapshot = await buildStatus(baseDeps(manager, ["7"], [3]), 3);
    expect(snapshot.streams).toHaveLength(0);
    expect(snapshot.restricted).toBe(true);
  });

  it("zeigt ihn der erlaubten Rolle mit Anwesenheitszahl und Peak", async () => {
    const presence = new PresenceBook();
    const { manager } = makeManager({
      paths: [{ name: "live/12-alice" }],
      presence,
      entries: [entry()],
    });
    presence.track("live/12-alice", 12, [3, 4, 5], 1_000);

    const snapshot = await buildStatus(baseDeps(manager, ["7"], [7]), 7);
    expect(snapshot.streams).toHaveLength(1);
    expect(snapshot.streams[0]?.viewers).toBe(3);
    expect(snapshot.streams[0]?.peakViewers).toBe(3);
  });
});
