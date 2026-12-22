/**
 * Verifies the registrations made in onLoad against the command contract:
 * names, ephemerality (secret-bearing commands must be ephemeral), and the
 * MANAGE_PLUGINS requirement on the admin commands.
 *
 * onLoad is exercised with a mock ctx that satisfies the parts it uses:
 * commands, settings, actions, events, channels, users, voice (S2).
 */

import { describe, expect, it } from "bun:test";
import { onLoad } from "../../src/server";
import { hashSecret } from "../../src/services/secrets";
import type { Permission } from "@sharkord/plugin-sdk";
import { MANAGE_PLUGINS } from "../../src/types";
import { makeTempDataPath } from "../helpers/temp-data";

interface Registered {
  name: string;
  description?: string;
  args?: unknown[];
  requires?: Permission;
  ephemeral?: boolean;
  executes: (ctx: { userId: number }, args: never) => Promise<unknown>;
}

interface RegisteredAction {
  name: string;
  executes: (ctx: { userId: number }, payload: never) => Promise<unknown>;
}

export function mockContext(dataPath = makeTempDataPath()) {
  const registered: Registered[] = [];
  const actions: RegisteredAction[] = [];
  const events: string[] = [];
  const log: string[] = [];
  const settings = new Map<string, unknown>([
    ["maxStreams", 6],
    ["ffmpegPath", "ffmpeg"],
  ]);
  const ctx = {
    path: dataPath,
    dataPath,
    pluginId: "sharkord-castmate",
    logger: {
      log: (msg: string) => log.push(msg),
      debug: () => {},
      error: (msg: string) => log.push(`ERROR ${msg}`),
    },
    commands: { register: (command: Registered) => registered.push(command) },
    actions: { register: (action: RegisteredAction) => actions.push(action) },
    settings: {
      register: async (definitions: Array<{ key: string; defaultValue: unknown }>) => {
        for (const d of definitions) if (!settings.has(d.key)) settings.set(d.key, d.defaultValue);
        return {
          get: (key: string) => settings.get(key),
          set: (key: string, value: unknown) => settings.set(key, value),
        };
      },
    },
    events: {
      on: (event: string, _handler: unknown) => {
        events.push(event);
        return () => {};
      },
    },
    channels: { list: async () => [] },
    users: { get: async (id: number) => ({ id, name: `User ${id}` }) },
    ui: { enable: () => {}, disable: () => {} },
    permissions: { userCan: async (_id: number, _p: Permission) => true },
    voice: {
      getState: () => ({ users: [], externalStreams: {}, activeSince: null }),
      getRouter: () => {
        throw new Error("no voice runtime in this test");
      },
      createWebRtcTransport: async () => {
        throw new Error("no voice runtime in this test");
      },
      createStream: () => {
        throw new Error("no voice runtime in this test");
      },
      getListenInfo: () => ({ ip: "127.0.0.1", announcedAddress: undefined }),
    },
  };
  return { ctx, registered, actions, events, log };
}

describe("onLoad", () => {
  it("registers the S1 and S2 commands", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    expect(registered.map((c) => c.name).sort()).toEqual([
      "castmate-install-deps",
      "castmate-log",
      "castmate-me",
      "castmate-quality",
      "castmate-regenerate",
      "castmate-revoke",
      "castmate-revoke-all",
      "castmate-revoke-user",
      "castmate-status",
      "castmate-stop",
      "castmate-watch",
    ]);
  });

  it("makes castmate-regenerate ephemeral and never makes revoke-all ephemeral", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    const byName = Object.fromEntries(registered.map((c) => [c.name, c]));
    expect(byName["castmate-regenerate"]?.ephemeral).toBe(true);
    expect(byName["castmate-revoke-all"]?.ephemeral).toBe(false);
  });

  it("requires MANAGE_PLUGINS on the admin commands", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    const byName = Object.fromEntries(registered.map((c) => [c.name, c]));
    expect(byName["castmate-revoke-all"]?.requires).toBe(MANAGE_PLUGINS);
    expect(byName["castmate-revoke-user"]?.requires).toBe(MANAGE_PLUGINS);
  });

  it("answers castmate-me over the registered command without the secret", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    const regenerate = registered.find((c) => c.name === "castmate-regenerate")!;
    const me = registered.find((c) => c.name === "castmate-me")!;
    const regenAnswer = String(await regenerate.executes({ userId: 1 }, undefined as never));
    const secret = regenAnswer.split("\n").find((l) => l.startsWith("Secret: "))!.slice(8);
    const meAnswer = String(await me.executes({ userId: 1 }, undefined as never));
    expect(meAnswer).toContain("/live/1-user-1");
    expect(meAnswer).not.toContain(secret);
    // and the persisted hash matches the handed-out secret
    const { loadStore } = await import("../../src/services/store");
    const reg = (await loadStore(ctx.dataPath)).users["1"];
    expect(reg?.secretHash).toBe(await hashSecret(secret));
  });

  it("does not log secrets or paths at load", async () => {
    const { ctx, log } = mockContext();
    await onLoad(ctx as never);
    expect(log.join("\n")).not.toMatch(/Secret:|live\//);
  });

  it("registers the four client actions (CMATE-048: called with three args)", async () => {
    const { ctx, actions } = mockContext();
    await onLoad(ctx as never);
    expect(actions.map((a) => a.name).sort()).toEqual(["castmate:paths", "castmate:start", "castmate:status", "castmate:stop"]);
  });

  it("subscribes to the voice runtime events (CMATE-042/043)", async () => {
    const { ctx, events } = mockContext();
    await onLoad(ctx as never);
    expect(events).toContain("voice:runtime_initialized");
    expect(events).toContain("voice:runtime_closed");
  });

  it("status answers an idle voice runtime as a state, not a throw (channel listed, no runtime)", async () => {
    // A joined voice channel without a runtime: channels.list() returns it,
    // voice.getState throws exactly like the host does.
    const { ctx, actions } = mockContext();
    ctx.channels.list = async () => [{ id: 1 }] as never;
    ctx.voice.getState = ((channelId: number) => {
      throw new Error(`Voice runtime not found for channel ID ${channelId}`);
    }) as never;
    await onLoad(ctx as never);
    const status = actions.find((a) => a.name === "castmate:status")!;
    const answer = (await status.executes({ userId: 1 }, undefined as never)) as {
      channelId?: number;
      voiceReady: boolean;
      hint?: string;
    };
    expect(answer.channelId).toBeUndefined();
    expect(answer.voiceReady).toBe(false);
    expect(answer.hint).toContain("voice channel");
  });

  it("writes the ingest config with registered paths only (CMATE-027)", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    const regenerate = registered.find((c) => c.name === "castmate-regenerate")!;
    await regenerate.executes({ userId: 7 }, undefined as never);
    // onLoad wrote an empty config; a second write with the new path:
    const { loadStore } = await import("../../src/services/store");
    const { writeIngestConfig, ingestConfigPath } = await import("../../src/services/ingest-config");
    const users = Object.values((await loadStore(ctx.dataPath)).users);
    await writeIngestConfig(ctx.dataPath, users);
    const text = await Bun.file(ingestConfigPath(ctx.dataPath)).text();
    expect(text).toContain('"live/7-user-7":');
    // The header says "Contains no secrets."; the generated paths carry none.
    expect(text).not.toContain("Secret:");
    expect(text).not.toMatch(/pass(word)?:/i);
  });
});
