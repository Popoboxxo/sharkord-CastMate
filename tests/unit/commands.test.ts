import { describe, expect, it } from "bun:test";
import {
  handleMe,
  handleRegenerate,
  handleRevoke,
  handleRevokeAll,
  handleRevokeUser,
  handleStatus,
  type HandlerDeps,
} from "../../src/commands/handlers";
import { issueSecret } from "../../src/services/registration";
import { hashSecret } from "../../src/services/secrets";
import type { MediaMtxProbe } from "../../src/types";
import { makeTempDataPath } from "../helpers/temp-data";

function deps(overrides: Partial<HandlerDeps> = {}): HandlerDeps {
  return {
    dataPath: makeTempDataPath(),
    mediaMtx: {
      apiUrl: "http://127.0.0.1:9997",
      publishHost: "stream.local",
      rtmpPort: 1935,
      srtPort: 8890,
    },
    displayName: async () => "Max Mustermann",
    probe: async () => ({
      reachable: true,
      authPerPath: true,
      warnings: [],
      activePaths: [],
    }),
    hasPermission: async () => false,
    ...overrides,
  };
}

describe("castmate-me", () => {
  it("says not registered before the first registration", async () => {
    const answer = await handleMe(deps(), 1);
    expect(answer).toContain("not registered");
  });

  it("shows path and secret state but NEVER the secret", async () => {
    const d = deps();
    const { secret } = await issueSecret({
      dataPath: d.dataPath,
      userId: 1,
      displayName: async () => "Max Mustermann",
    });
    const answer = await handleMe(d, 1);
    expect(answer).toContain("/live/1-max-mustermann");
    expect(answer).toContain("Secret: set");
    expect(answer).not.toContain(secret);
  });

  it("reports a revoked secret as none", async () => {
    const d = deps();
    await issueSecret({ dataPath: d.dataPath, userId: 1, displayName: async () => "A" });
    await handleRevoke(d, 1);
    expect(await handleMe(d, 1)).toContain("none (revoked");
  });
});

describe("castmate-regenerate", () => {
  it("returns the plaintext secret exactly once (command is ephemeral)", async () => {
    const d = deps();
    const answer = await handleRegenerate(d, 2);
    const secretLine = answer.split("\n").find((l) => l.startsWith("Secret: "));
    expect(secretLine).toBeDefined();
    const secret = secretLine!.slice("Secret: ".length);
    expect(secret.length).toBeGreaterThanOrEqual(32);
    // A second call does not repeat the old secret.
    const second = await handleRegenerate(d, 2);
    expect(second).not.toContain(secret);
  });

  it("includes the publish urls for the registered path", async () => {
    const answer = await handleRegenerate(deps(), 2);
    expect(answer).toContain("rtmp://stream.local:1935/live/2-max-mustermann");
    expect(answer).toContain("srt://stream.local:8890?streamid=publish:live/2-max-mustermann");
  });
});

describe("secret never in non-ephemeral answers", () => {
  // Only castmate-regenerate is ephemeral. Every other answer must not carry
  // the secret, the hash, or any prefix of them.
  it("holds for me / revoke / status / revoke-all", async () => {
    const d = deps({ hasPermission: async () => true });
    const regenAnswer = await handleRegenerate(d, 8);
    const secret = regenAnswer.split("\n").find((l) => l.startsWith("Secret: "))!.slice(8);
    const hash = await hashSecret(secret);
    const answers = [
      await handleMe(d, 8),
      await handleStatus(d, 8),
      await handleRevokeAll(d, 8, { confirm: true }),
      await handleRevokeUser(d, 8, 8),
      await handleRevoke(d, 8),
    ];
    for (const answer of answers) {
      expect(answer).not.toContain(secret);
      expect(answer).not.toContain(hash);
      expect(answer).not.toContain(secret.slice(0, 12));
    }
  });
});

describe("castmate-revoke", () => {
  it("removes access: me reports none afterwards", async () => {
    const d = deps();
    await handleRegenerate(d, 3);
    expect(await handleRevoke(d, 3)).toContain("revoked");
    expect(await handleMe(d, 3)).toContain("none");
  });

  it("is harmless without a registration", async () => {
    expect(await handleRevoke(deps(), 99)).toContain("nothing to revoke");
  });
});

describe("castmate-status", () => {
  it("reports MediaMTX unreachable without throwing", async () => {
    const d = deps({ probe: async () => ({ reachable: false, error: "connection refused" }) });
    const answer = await handleStatus(d, 1);
    expect(answer).toContain("MediaMTX: unreachable");
    expect(answer).toContain("connection refused");
  });

  it("warns when per-path auth is missing", async () => {
    const probe: MediaMtxProbe = {
      reachable: true,
      authPerPath: false,
      warnings: ["MediaMTX: authMethod internal + user any"],
      activePaths: [],
    };
    const answer = await handleStatus(deps({ probe: async () => probe }), 1);
    expect(answer).toContain("Per-path auth: NOT verified");
    expect(answer).toContain("WARNING: MediaMTX: authMethod internal + user any");
  });

  it("calls an active path 'ingest only', never 'live' (a publisher is not a stream)", async () => {
    const d = deps({
      probe: async (_cfg, paths) => ({
        reachable: true,
        authPerPath: true,
        warnings: [],
        activePaths: paths,
      }),
    });
    await issueSecret({ dataPath: d.dataPath, userId: 1, displayName: async () => "A" });
    const answer = await handleStatus(d, 1);
    // Requirement changed: an active MediaMTX path proves a publisher, not a
    // stream in a channel. The old text claimed "live" for exactly that state,
    // which is how the card stayed green while nobody could see anything.
    expect(answer).toContain("ingest only");
    expect(answer).not.toContain("Your stream: live");
  });

  it("says live only when the bridge is running", async () => {
    const d = deps({
      probe: async (_cfg, paths) => ({ reachable: true, authPerPath: true, warnings: [], activePaths: paths }),
      isBridged: () => true,
    });
    await issueSecret({ dataPath: d.dataPath, userId: 1, displayName: async () => "A" });
    expect(await handleStatus(d, 1)).toContain("Your stream: live in your voice channel");
  });

  it("says offline when nobody publishes and nothing is bridged", async () => {
    const d = deps({ probe: async () => ({ reachable: true, authPerPath: true, warnings: [], activePaths: [] }) });
    await issueSecret({ dataPath: d.dataPath, userId: 1, displayName: async () => "A" });
    expect(await handleStatus(d, 1)).toContain("Your stream: offline");
  });

  it("passes only the caller's path to the probe", async () => {
    let seen: string[] = [];
    const d = deps({
      probe: async (_cfg, paths) => {
        seen = paths;
        return { reachable: true, authPerPath: true, warnings: [], activePaths: [] };
      },
    });
    await issueSecret({ dataPath: d.dataPath, userId: 1, displayName: async () => "A" });
    await handleStatus(d, 1);
    expect(seen).toEqual(["live/1-a"]);
  });
});

describe("castmate-revoke-all permission", () => {
  it("refuses without MANAGE_PLUGINS", async () => {
    const d = deps({ hasPermission: async () => false });
    await handleRegenerate(d, 5);
    expect(await handleRevokeAll(d, 5, { confirm: true })).toContain("MANAGE_PLUGINS");
  });

  it("asks for confirm even with the permission", async () => {
    const d = deps({ hasPermission: async () => true });
    await handleRegenerate(d, 5);
    expect(await handleRevokeAll(d, 5, {})).toContain("confirm:true");
  });

  it("revokes everything with permission + confirm", async () => {
    const d = deps({ hasPermission: async () => true });
    await handleRegenerate(d, 5);
    await handleRegenerate(d, 6);
    expect(await handleRevokeAll(d, 5, { confirm: true })).toContain("2 registration(s)");
    expect(await handleMe(d, 6)).toContain("not registered");
  });

  it("checks the invoker, not the target, for revoke-user", async () => {
    const asked: number[] = [];
    const d = deps({
      hasPermission: async (userId) => {
        asked.push(userId);
        return userId === 1;
      },
    });
    await handleRegenerate(d, 2);
    // Admin 1 may revoke user 2:
    expect(await handleRevokeUser(d, 1, 2)).toContain("revoked");
    // User 3 may not:
    expect(await handleRevokeUser(d, 3, 2)).toContain("MANAGE_PLUGINS");
    expect(asked).toContain(3);
  });
});
