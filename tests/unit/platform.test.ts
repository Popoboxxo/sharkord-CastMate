import { describe, expect, it } from "bun:test";
import {
  analyzeAuthConfig,
  listActivePaths,
  patchPathConfig,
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

  it("defaults the HLS port to 8888 and accepts an override", () => {
    expect(resolveMediaMtxConfig({}).hlsPort).toBe(8888);
    expect(resolveMediaMtxConfig({ hlsPort: 9888 }).hlsPort).toBe(9888);
    expect(resolveMediaMtxConfig({ hlsHost: "edge.local" }).hlsHost).toBe("edge.local");
  });
});

describe("listActivePaths (S2 polling source)", () => {
  const config = { apiUrl: "http://fake:9997", publishHost: "x", rtmpPort: 1935, srtPort: 8890 };

  it("returns only ready paths whose source is a publisher", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({
        items: [
          { name: "live/1-a", ready: true, source: "publisher" },
          { name: "live/2-b", ready: true, source: null },
          { name: "live/3-c", ready: false, source: "publisher" },
        ],
      })) as unknown as typeof fetch;
    try {
      const { paths, error } = await listActivePaths(config);
      expect(error).toBeUndefined();
      expect(paths.map((p) => p.name)).toEqual(["live/1-a"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("never throws: an unreachable server is an empty list plus an error", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    try {
      const { paths, error } = await listActivePaths(config);
      expect(paths).toEqual([]);
      expect(error).toContain("ECONNREFUSED");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("patchPathConfig", () => {
  const config = { apiUrl: "http://fake:9997", publishHost: "x", rtmpPort: 1935, srtPort: 8890 };

  it("PATCHes one path and reports ok", async () => {
    const realFetch = globalThis.fetch;
    let seen: { url: string; method?: string; body?: string } = { url: "" };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(input), method: init?.method, body: String(init?.body) };
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const result = await patchPathConfig(config, "live/1-a", { runOnDemand: false });
      expect(result).toEqual({ ok: true });
      expect(seen.url).toBe("http://fake:9997/v3/config/paths/patch/live%2F1-a");
      expect(seen.method).toBe("PATCH");
      expect(JSON.parse(seen.body ?? "{}")).toEqual({ runOnDemand: false });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("returns the HTTP status instead of throwing", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    try {
      const result = await patchPathConfig(config, "live/1-a", {});
      expect(result).toEqual({ ok: false, error: "PATCH live/1-a -> HTTP 404" });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
