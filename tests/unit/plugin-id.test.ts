/**
 * The host rejects plugin ids that are not /^[a-z0-9-]+$/ (zPluginId in
 * packages/shared/src/plugins/primitives.ts). A mixed-case id makes the server
 * throw "Invalid plugin ID" while loading and the plugin never registers.
 *
 * This test pins the manifest id to the host rule so the build cannot ship an
 * artifact that fails to load.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const root = join(import.meta.dir, "..", "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8")) as {
  name: string;
  sharkord?: Record<string, string>;
};

/** Same rule as the host: lowercase letters, digits, dashes, 1..64 chars. */
const HOST_PLUGIN_ID = /^[a-z0-9-]{1,64}$/;

describe("plugin id", () => {
  it("matches the host rule for plugin ids", () => {
    const id = pkg.sharkord?.id ?? pkg.name;
    expect(HOST_PLUGIN_ID.test(id)).toBe(true);
  });

  it("is declared explicitly instead of derived from the package name", () => {
    expect(pkg.sharkord?.id).toBeDefined();
  });

  it("rejects a mixed-case id", () => {
    expect(HOST_PLUGIN_ID.test("sharkord-CastMate")).toBe(false);
  });
});
