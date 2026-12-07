import { describe, expect, it } from "bun:test";
import {
  analyzeAuthConfig,
  probeMediaMtx,
  resolveMediaMtxConfig,
  type MediaMtxGlobalConfig,
} from "../../src/platform";

const openAuth: MediaMtxGlobalConfig = {
  authMethod: "internal",
  authInternalUsers: [
    { user: "any", pass: "", ips: [], permissions: [{ action: "publish" }] },
  ],
};

const perPathAuth: MediaMtxGlobalConfig = {
  authMethod: "internal",
  authInternalUsers: [
    { user: "alice", pass: "x", ips: [], permissions: [{ action: "publish", path: "live/1-alice" }] },
  ],
};

describe("analyzeAuthConfig", () => {
  it("flags authMethod internal + user any (the S1 finding)", () => {
    const warnings = analyzeAuthConfig(openAuth);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("user any");
  });

  it("stays quiet when every user entry is scoped to a path", () => {
    expect(analyzeAuthConfig(perPathAuth)).toEqual([]);
  });

  it("says it cannot verify a non-internal auth method", () => {
    const warnings = analyzeAuthConfig({ authMethod: "http" });
    expect(warnings[0]).toContain('authMethod is "http"');
  });

  it("treats a missing authMethod as internal (MediaMTX default)", () => {
    expect(analyzeAuthConfig({ authInternalUsers: [{ user: "any" }] }).length).toBe(1);
  });
});

describe("probeMediaMtx", () => {
  it("returns reachable:false instead of throwing when the server is down", async () => {
    const probe = await probeMediaMtx({
      apiUrl: "http://127.0.0.1:1", // nothing listens there
      publishHost: "x",
      rtmpPort: 1935,
      srtPort: 8890,
    });
    expect(probe.reachable).toBe(false);
    if (!probe.reachable) expect(probe.error.length).toBeGreaterThan(0);
  });

  it("reads paths and auth config from a fake MediaMTX", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/v3/paths/list")) {
        return Response.json({
          itemCount: 2,
          items: [
            { name: "live/1-alice", ready: true },
            { name: "live/2-bob", ready: false },
          ],
        });
      }
      if (url.endsWith("/v3/config/global/get")) return Response.json(openAuth);
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    try {
      const probe = await probeMediaMtx(
        { apiUrl: "http://fake:9997", publishHost: "x", rtmpPort: 1935, srtPort: 8890 },
        ["live/1-alice"],
      );
      expect(probe.reachable).toBe(true);
      if (probe.reachable) {
        expect(probe.activePaths).toEqual(["live/1-alice"]);
        expect(probe.authPerPath).toBe(false);
        expect(probe.warnings[0]).toContain("user any");
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("reports a non-2xx API answer as unreachable", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    try {
      const probe = await probeMediaMtx({
        apiUrl: "http://fake:9997",
        publishHost: "x",
        rtmpPort: 1935,
        srtPort: 8890,
      });
      expect(probe.reachable).toBe(false);
      if (!probe.reachable) expect(probe.error).toContain("401");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("resolveMediaMtxConfig", () => {
  it("returns defaults and applies overrides", () => {
    const cfg = resolveMediaMtxConfig({ publishHost: "obs.example.com", rtmpPort: 11935 });
    expect(cfg.publishHost).toBe("obs.example.com");
    expect(cfg.rtmpPort).toBe(11935);
    expect(cfg.apiUrl.startsWith("http")).toBe(true);
  });
});
