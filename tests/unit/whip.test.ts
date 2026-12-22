import { describe, expect, it } from "bun:test";
import { whipUrl, DEFAULT_WHIP_PORT } from "../../src/services/paths";
import { startStream } from "../../src/actions/handlers";
import { authorizeMediamtx, authQuery } from "../../src/services/auth";
import { issueSecret } from "../../src/services/registration";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("WHIP ingest URL", () => {
  it("builds the MediaMTX WHIP endpoint", () => {
    expect(whipUrl("stream.local", 8889, "live/1-alice")).toBe("http://stream.local:8889/live/1-alice/whip");
    expect(whipUrl("stream.local", undefined, "/live/1-alice")).toBe(`http://stream.local:${DEFAULT_WHIP_PORT}/live/1-alice/whip`);
  });
});

describe("startStream preflight", () => {
  it("fails before allocating a stream when ffmpeg is unusable", async () => {
    let called = false;
    const deps = {
      manager: { startForPath: async () => { called = true; return { message: "started" }; } },
      mediaMtx: { apiUrl: "x", publishHost: "h", rtmpPort: 1935, srtPort: 8890 },
      channelIdForUser: async () => 10,
      pathForUser: async () => "live/1-alice",
      displayName: async () => "Alice",
      hasPermission: async () => true,
      ffmpegPath: () => "/nonexistent/definitely-not-ffmpeg",
    };
    const reply = await startStream(deps as never, 1);
    expect(reply).toContain("ffmpeg is not usable");
    expect(reply).toContain("/castmate-install-deps");
    expect(called).toBe(false);
  });
});

describe("WHIP auth hook body", () => {
  it("uses the query string when WebRTC sends an empty password field", async () => {
    const dataPath = mkdtempSync(join(tmpdir(), "cmate-whip-auth-"));
    const { registration, secret } = await issueSecret({ dataPath, userId: 7, displayName: "Seven" });
    const body = { action: "publish", path: registration.path, protocol: "webrtc", password: "", query: authQuery(registration.path, secret).slice(1) };
    expect((await authorizeMediamtx(dataPath, body)).allow).toBe(true);
    const bad = { ...body, query: authQuery(registration.path, "wrong").slice(1) };
    expect((await authorizeMediamtx(dataPath, bad)).allow).toBe(false);
  });
});
