/**
 * Verifies the registrations made in onLoad against the command contract:
 * names, ephemerality (secret-bearing commands must be ephemeral), and the
 * MANAGE_PLUGINS requirement on the admin commands.
 *
 * onLoad is exercised with a mock ctx that satisfies the parts it uses.
 */

import { describe, expect, it } from "bun:test";
import { onLoad } from "../../src/server";
import { hashSecret } from "../../src/secrets";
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

function mockContext(dataPath = makeTempDataPath()) {
  const registered: Registered[] = [];
  const log: string[] = [];
  const ctx = {
    path: dataPath,
    dataPath,
    pluginId: "sharkord-CastMate",
    logger: {
      log: (msg: string) => log.push(msg),
      debug: () => {},
      error: (msg: string) => log.push(`ERROR ${msg}`),
    },
    commands: { register: (command: Registered) => registered.push(command) },
    users: { get: async (id: number) => ({ id, name: `User ${id}` }) },
    permissions: { userCan: async (_id: number, _p: Permission) => true },
  };
  return { ctx, registered, log };
}

describe("onLoad", () => {
  it("registers exactly the S1 commands", async () => {
    const { ctx, registered } = mockContext();
    await onLoad(ctx as never);
    expect(registered.map((c) => c.name).sort()).toEqual([
      "castmate-me",
      "castmate-regenerate",
      "castmate-revoke",
      "castmate-revoke-all",
      "castmate-revoke-user",
      "castmate-status",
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
    const { loadStore } = await import("../../src/store");
    const reg = (await loadStore(ctx.dataPath)).users["1"];
    expect(reg?.secretHash).toBe(await hashSecret(secret));
  });

  it("does not log secrets or paths at load", async () => {
    const { ctx, log } = mockContext();
    await onLoad(ctx as never);
    expect(log.join("\n")).not.toMatch(/Secret:|live\//);
  });
});
