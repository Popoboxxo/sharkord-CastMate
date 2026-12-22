/**
 * Port aus stream-with-friends (0.4.2) — jetzt auch auf der 0.3.x-Linie.
 *
 * Geprüft wird, was den Port ausmacht: Anwesenheitszählung (Streamer zählt
 * nicht, Rejoin doppelt nicht, Peak bleibt), Rollen-Sichtbarkeit + Join-
 * Abweisung, Live-Ping/Abschlussbilanz-Texte, HLS-URL und die Anbindung in
 * buildStatus (Rollenfilter, Presence-Zahlen, hlsUrl).
 */
import { describe, expect, it } from "bun:test";
import { buildStatus, hlsUrlFor, viewerBase, type ActionDeps } from "../../src/actions/handlers";
import { buildStartPing, buildStopSummary, formatDuration } from "../../src/services/notify";
import { PresenceBook } from "../../src/services/presence";
import { isAllowedByRoles, isRestrictionActive, joinRejection, parseAllowedRoleIds } from "../../src/services/roles";
import { StreamRegistry } from "../../src/services/stream-registry";
import { buildHlsUrl, hlsPath } from "../../src/services/viewer";

describe("PresenceBook (Zuschauerzahl + Peak)", () => {
  it("zählt den Streamer nicht, Rejoin nicht doppelt, Peak bleibt", () => {
    const book = new PresenceBook();
    book.track("live/1-a", 1, [1, 2, 3], 100);
    expect(book.stats("live/1-a")).toMatchObject({ viewers: 2, peakViewers: 2, startedAt: 100 });
    book.addViewer("live/1-a", 2, 1);
    expect(book.stats("live/1-a")!.viewers).toBe(2);
    book.addViewer("live/1-a", 4, 1);
    expect(book.stats("live/1-a")).toMatchObject({ viewers: 3, peakViewers: 3 });
    book.removeViewer("live/1-a", 4);
    book.removeViewer("live/1-a", 3);
    expect(book.stats("live/1-a")).toMatchObject({ viewers: 1, peakViewers: 3 });
    book.drop("live/1-a");
    expect(book.stats("live/1-a")).toBeUndefined();
  });
});

describe("Rollen", () => {
  it("zerlegt unsaubere Eingaben und filtert", () => {
    expect(parseAllowedRoleIds(" 3, 4;5  3 ")).toEqual(["3", "4", "5"]);
    expect(parseAllowedRoleIds("")).toEqual([]);
    expect(isRestrictionActive([])).toBe(false);
    expect(isAllowedByRoles([7], [])).toBe(true);
    expect(isAllowedByRoles([7], ["3", "4"])).toBe(false);
    expect(isAllowedByRoles([3, 7], ["3"])).toBe(true);
  });
  it("weist den Join nur bei laufender Beschränkung und fremder Rolle ab", () => {
    const base = { allowedRoleIds: ["3"], userRoleIds: [7], streamsInChannel: 1, movedByModerator: false };
    expect(joinRejection(base)).toBeDefined();
    expect(joinRejection({ ...base, allowedRoleIds: [] })).toBeUndefined();
    expect(joinRejection({ ...base, userRoleIds: [3] })).toBeUndefined();
    expect(joinRejection({ ...base, streamsInChannel: 0 })).toBeUndefined();
    expect(joinRejection({ ...base, movedByModerator: true })).toBeUndefined();
  });
});

describe("Notify-Texte", () => {
  it("Dauer, Ping, Bilanz", () => {
    expect(formatDuration(4 * 60_000 + 12_000)).toBe("4m 12s");
    expect(formatDuration(58_000)).toBe("58s");
    expect(buildStartPing("Alice", "#talk")).toContain("Alice");
    expect(buildStartPing("Alice", "#talk")).toContain("#talk");
    const s = buildStopSummary({ streamerName: "Alice", durationMs: 120_000, peakViewers: 3, viewerNames: ["Bob"] });
    expect(s).toContain("Alice");
    expect(s).toContain("2m 0s");
    expect(s).toContain("peak 3");
    expect(s).toContain("Bob");
  });
});

describe("HLS-Viewer-URL", () => {
  it("baut die Playlist-URL aus Host, Port und Pfad", () => {
    expect(hlsPath("live/1-alice")).toBe("live/1-alice");
    expect(buildHlsUrl({ host: "stream.local", path: "live/1-a" })).toBe("http://stream.local:8888/live/1-a/index.m3u8");
    expect(buildHlsUrl({ host: "https://stream.local:9443/", path: "live/1-a" })).toBe("https://stream.local:9443/live/1-a/index.m3u8");
    const mt = { apiUrl: "x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890 };
    expect(viewerBase(mt)).toEqual({ host: "stream.local", port: 8888 });
    expect(hlsUrlFor(mt, "live/1-a")).toBe("http://stream.local:8888/live/1-a/index.m3u8");
    expect(hlsUrlFor({ ...mt, hlsHost: "hls.example", hlsPort: 9000 }, "live/1-a")).toBe("http://hls.example:9000/live/1-a/index.m3u8");
  });
});

describe("buildStatus mit Port-Features", () => {
  const mkDeps = (over: Partial<ActionDeps> = {}, presence = new PresenceBook()): ActionDeps => ({
    manager: { registry: registryWith(), voiceState: () => ({}), presence } as never,
    mediaMtx: { apiUrl: "x", publishHost: "stream.local", rtmpPort: 1935, srtPort: 8890 },
    channelIdForUser: async () => 10,
    pathForUser: async () => undefined,
    displayName: async (id) => `User ${id}`,
    isMediaMtxReachable: async () => true,
    roleIds: async () => [7],
    allowedRoleIds: () => [],
    ...over,
  });
  function registryWith() {
    const r = new StreamRegistry(() => 6);
    r.add({ path: "live/2-bob", userId: 2, channelId: 10, protocol: "rtmp", startedAt: Date.now() - 5000 });
    return r;
  }

  it("zeigt Streams mit Anwesenheitszahl, Peak und hlsUrl", async () => {
    const presence = new PresenceBook();
    presence.track("live/2-bob", 2, [2, 9, 8], Date.now() - 5000);
    presence.removeViewer("live/2-bob", 8);
    const st = await buildStatus(mkDeps({}, presence), 1);
    expect(st.streams).toHaveLength(1);
    expect(st.streams[0]).toMatchObject({ viewers: 1, peakViewers: 2, hlsUrl: "http://stream.local:8888/live/2-bob/index.m3u8" });
  });

  it("verbirgt Streams vor fremden Rollen und zeigt sie erlaubten", async () => {
    const hidden = await buildStatus(mkDeps({ allowedRoleIds: () => ["3"], roleIds: async () => [7] }), 1);
    expect(hidden.streams).toEqual([]);
    const shown = await buildStatus(mkDeps({ allowedRoleIds: () => ["3", "7"], roleIds: async () => [7] }), 1);
    expect(shown.streams).toHaveLength(1);
  });
});
