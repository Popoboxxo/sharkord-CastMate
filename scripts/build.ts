#!/usr/bin/env bun
/**
 * Build for sharkord-CastMate (Plugin-SDK 2, Sharkord v0.0.33).
 *
 * Emits dist/<id>/:
 *   server/index.js   from src/server.ts
 *   manifest.json     sdkVersion 2
 *
 * S1 has no client bundle yet: the UI ships with S2+ (VOICE_CONTROLS etc.).
 * When it lands, build it with Bun.build (browser target, React aliased to the
 * host instance) and write it to client/index.js.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

const pkg = JSON.parse(readFileSync("package.json", "utf-8")) as {
  name: string;
  version: string;
  sharkord?: Record<string, string>;
};
const PLUGIN_NAME: string = pkg.name;
const OUTDIR = `dist/${PLUGIN_NAME}`;

const isUrl = (s: unknown): s is string => typeof s === "string" && /^https?:\/\/.+/.test(s);

async function main(): Promise<void> {
  if (existsSync("dist")) await Bun.$`rm -rf dist`;
  mkdirSync(join(OUTDIR, "server"), { recursive: true });

  const server = await Bun.build({
    entrypoints: ["src/server.ts"],
    outdir: join(OUTDIR, "server"),
    target: "bun",
    format: "esm",
    minify: true,
    naming: "index.[ext]",
    // @sharkord/* is provided by the host at runtime, never bundled.
    external: ["@sharkord/plugin-sdk", "@sharkord/shared", "@sharkord/ui", "mediasoup"],
  });
  if (!server.success) {
    console.error("Server build failed:", server.logs);
    process.exit(1);
  }
  console.log(`✓ server bundle: ${OUTDIR}/server/index.js`);

  const sk = pkg.sharkord ?? {};
  const manifest: Record<string, unknown> = {
    id: PLUGIN_NAME,
    name: sk.name || "CastMate",
    author: sk.author || "Unknown",
    description: (sk.description || "CastMate").trim(),
    sdkVersion: 2,
    version: pkg.version,
  };
  if (isUrl(sk.homepage)) manifest.homepage = sk.homepage;
  if (isUrl(sk.logo)) manifest.logo = sk.logo;
  writeFileSync(join(OUTDIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`✓ manifest.json (v${pkg.version}, sdk=2)`);
  console.log(`\n✓ Build complete: ${OUTDIR}/`);
}

main();
