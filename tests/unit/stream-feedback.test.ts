import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, statSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { startStream, type ActionDeps } from "../../src/actions/handlers";
import { authQuery, authorizeMediamtx, createMediamtxAuthHandler, streamKeyWithAuth } from "../../src/services/auth";
import { startBitrateWatch } from "../../src/services/bitrate-watch";
import { installFfmpeg } from "../../src/services/dependency-install";
import { analyzeAuthConfig } from "../../src/services/platform";
import { issueSecret } from "../../src/services/registration";
import { blockStream, getStreamBlock, resetStreamBlocks } from "../../src/services/stream-blocks";
import { addStreamLog, clearStreamLog, getStreamLog, MAX_LOG_ENTRIES, resetStreamLogs } from "../../src/services/stream-log";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("stream log", () => {
  it("dedupes consecutive identical messages and counts them", () => {
    resetStreamLogs();
    addStreamLog(1, "Stream started in channel 10.", false, 1000);
    addStreamLog(1, "Stream started in channel 10.", false, 2000);
    addStreamLog(1, "ffmpeg exited unexpectedly (code 255).", true, 3000);
    const log = getStreamLog(1);
    expect(log.length).toBe(2);
    expect(log[0]).toMatchObject({ message: "ffmpeg exited unexpectedly (code 255).", isError: true, count: 1 });
    expect(log[1]).toMatchObject({ message: "Stream started in channel 10.", count: 2, at: 2000 });
    expect(getStreamLog(1)[0]).not.toBe(log[0]);
    clearStreamLog(1);
    expect(getStreamLog(1)).toEqual([]);
  });

  it("caps at MAX_LOG_ENTRIES", () => {
    resetStreamLogs();
    for (let i = 0; i < MAX_LOG_ENTRIES + 10; i++) addStreamLog(2, `event ${i}`, false, i);
    expect(getStreamLog(2).length).toBe(MAX_LOG_ENTRIES);
    expect(getStreamLog(2)[0].message).toBe(`event ${MAX_LOG_ENTRIES + 9}`);
  });
});

describe("stream blocks", () => {
  it("blocks for the window and expires afterwards", () => {
    resetStreamBlocks();
    blockStream(5, "bitrate too high", 60_000, 1000);
    expect(getStreamBlock(5, 2000)).toBe("bitrate too high");
    expect(getStreamBlock(5, 61_001)).toBeUndefined();
  });
});

describe("bitrate watch", () => {
  it("fires only after consecutive over-limit samples", async () => {
    let kbps = 5000;
    let calls = 0;
    const watch = startBitrateWatch({
      maxKbps: () => 2000,
      sample: async () => kbps,
      intervalMs: 5,
      checksOver: 3,
      onOverLimit: (value, max) => {
        calls++;
        expect(value).toBe(5000);
        expect(max).toBe(2000);
      },
    });
    await sleep(60);
    watch.stop();
    expect(calls).toBe(1);

    let over = 0;
    const watch2 = startBitrateWatch({
      maxKbps: () => 0,
      sample: async () => 9000,
      intervalMs: 5,
      checksOver: 2,
      onOverLimit: () => over++,
    });
    await sleep(40);
    watch2.stop();
    expect(over).toBe(0);
  });
});

describe("auth config analysis", () => {
  it("accepts http auth pointing at the plugin hook and flags anything else", () => {
    expect(analyzeAuthConfig({ authMethod: "http", authHTTPAddress: "http://h:4991/plugins/sharkord-castmate/mediamtx-auth" })).toEqual([]);
    expect(analyzeAuthConfig({ authMethod: "http", authHTTPAddress: "http://elsewhere/auth" }).length).toBe(1);
    expect(analyzeAuthConfig({ authMethod: "internal", authInternalUsers: [{ user: "any", permissions: [{ action: "publish" }] }] }).length).toBe(1);
  });
});

describe("publish auth", () => {
  it("accepts a valid secret and rejects other/unknown paths", async () => {
    const dataPath = mkdtempSync(join(tmpdir(), "cmate-auth-"));
    const { registration, secret } = await issueSecret({ dataPath, userId: 9, displayName: "Nine" });
    expect((await authorizeMediamtx(dataPath, { action: "publish", path: registration.path, password: secret })).allow).toBe(true);
    expect((await authorizeMediamtx(dataPath, { action: "publish", path: registration.path, password: "wrong" })).allow).toBe(false);
    expect((await authorizeMediamtx(dataPath, { action: "publish", path: "live/unknown", password: secret })).allow).toBe(false);
    expect((await authorizeMediamtx(dataPath, { action: "read", path: registration.path })).allow).toBe(true);
    // password via RTMP query string (what OBS sends in the stream key)
    const query = authQuery(registration.path, secret);
    expect((await authorizeMediamtx(dataPath, { action: "publish", path: registration.path, query })).allow).toBe(true);
    expect(streamKeyWithAuth("9-nine", registration.path, secret)).toBe(`9-nine${query}`);
  });
});

describe("auth HTTP handler", () => {
  const call = async (handler: (req: never, res: never) => Promise<void>, body: unknown) => {
    const res: { statusCode: number; body?: string; headers: Record<string, string>; setHeader: (k: string, v: string) => void; end: (b?: string) => void } = {
      statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b ?? ""; },
    };
    const req = (async function* () { yield Buffer.from(JSON.stringify(body)); })();
    await handler(req as never, res as never);
    return res;
  };
  it("answers 200 with a JSON object for allowed publishes and 401 otherwise", async () => {
    const dataPath = mkdtempSync(join(tmpdir(), "cmate-authh-"));
    const { registration, secret } = await issueSecret({ dataPath, userId: 3, displayName: "Three" });
    const handler = createMediamtxAuthHandler(dataPath);
    const ok = await call(handler, { action: "publish", path: registration.path, password: secret });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("{}");
    const bad = await call(handler, { action: "publish", path: registration.path, password: "nope" });
    expect(bad.statusCode).toBe(401);
    expect(bad.body).toContain("invalid secret");
  });
});

describe("ffmpeg install", () => {
  it("castmate-install-deps refuses until the dependencyInstall gate is armed and requires admin", async () => {
    const { handleFfmpeg, CASTMATE_INSTALL_GATE_HELP } = await import("../../src/commands/handlers");
    const base = {
      dataPath: mkdtempSync(join(tmpdir(), "cmate-gate-")),
      hasPermission: async () => true,
      installGate: () => "",
      clearInstallGate: () => {},
      ffmpegPath: () => "ffmpeg",
      ensureFfmpeg: async () => ({ ok: true as const, path: "/x" }),
    };
    expect(await handleFfmpeg(base as never, 1)).toBe(CASTMATE_INSTALL_GATE_HELP);
    expect(await handleFfmpeg({ ...base, hasPermission: async () => false } as never, 2)).toBe("You do not have access to this command.");
  });

  it("verifies sha256 and byte length before placing the binary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cmate-ff-"));
    const script = Buffer.from("#!/bin/sh\necho fake-ffmpeg 1.0\nexit 0\n");
    const sha256 = createHash("sha256").update(script).digest("hex");
    const fetchImpl = (async () => new Response(script)) as unknown as typeof fetch;
    const ok = await installFfmpeg({ dataPath: dir, url: "https://example.test/ffmpeg", sha256, fetchImpl });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.path).toBe(join(dir, "bin", "ffmpeg"));
      if (process.platform !== "win32") {
        chmodSync(ok.path, 0o755);
        expect(statSync(ok.path).mode & 0o777).toBe(0o755);
      }
      expect(readFileSync(ok.path).equals(script)).toBe(true);
    }

    const dir2 = mkdtempSync(join(tmpdir(), "cmate-ff-"));
    const bad = await installFfmpeg({
      dataPath: dir2,
      url: "https://example.test/ffmpeg",
      sha256: "0".repeat(64),
      fetchImpl,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toContain("checksum");
    expect(existsSync(join(dir2, "bin", "ffmpeg"))).toBe(false);
  });
});

describe("startStream guards", () => {
  const deps = (over: Partial<ActionDeps>): ActionDeps => ({
    manager: {} as never,
    mediaMtx: { apiUrl: "x", publishHost: "h", rtmpPort: 1935, srtPort: 8890 },
    channelIdForUser: async () => 10,
    pathForUser: async () => "live/1-a",
    displayName: async () => "A",
    isMediaMtxReachable: async () => true,
    ...over,
  });

  it("returns the active cooldown instead of starting", async () => {
    const reply = await startStream(deps({ blocked: () => "Stream stopped: limit 2000 kbps." }), 1);
    expect(reply).toBe("Stream stopped: limit 2000 kbps.");
  });

  it("refuses without Share Screen permission in the channel", async () => {
    const reply = await startStream(deps({ canShareScreen: async () => false }), 1);
    expect(reply).toBe("You need the Share Screen permission in this voice channel to stream.");
  });
});
