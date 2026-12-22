# sharkord-CastMate

Sharkord plugin enabling authorized users to stream screen & audio via OBS (RTMP/SRT) to a self-hosted MediaMTX server, and watch each other's streams live via WebRTC/WHEP — without Sharkord's internal streaming mechanisms.

> [!WARNING]
> ## VibeCoding Experiment — Read Before Using
> This repository is intentionally run as a **VibeCoding experiment**.
> The primary goal is to demonstrate both the **benefits** and **risks** of LLM-driven development on a real but minimal project around Sharkord.
>
> ### Ground rules of this repo
> - **Source code interventions should happen only in absolute emergencies.**
> - The preferred workflow is to explore how far we can get with LLM providers, agent orchestration, and prompt-driven iteration.
> - This project is a **sandbox/playground** for experimenting with different AI coding styles, tooling, and operational patterns.
> - "Production hardening" is not the primary objective; learning effects and transparent trade-offs are.
> - And yes: it is also just a fun way to spend an evening with the Dudes on Sharkord, trying out weird and funny plugin ideas. :)
>
> In short: this is a practical lab setup around Sharkord to evaluate VibeCoding methods, compare approaches, and optionally extend a cool project while making limitations visible.

## Features

- Per-user persistent stream paths (`/live/<userId>-<slug>`)
- OBS-compatible publishing via RTMP/SRT
- Credentials delivered privately via an ephemeral command
- Read-only MediaMTX status (reachability, per-path auth warning)

## Commands (S1)

| Command | Ephemeral | Permission | What it does |
|---------|-----------|------------|--------------|
| `/castmate-me` | yes | — | Shows your path and whether a secret exists |
| `/castmate-regenerate` | yes | — | Creates/rotates your secret, shown exactly once |
| `/castmate-revoke` | yes | — | Revokes your own secret, keeps the path |
| `/castmate-status` | yes | — | MediaMTX reachability + your path |
| `/castmate-quality [hoch\|mittel\|niedrig]` | yes | — | Show all quality presets or set yours (OBS resolution/fps/bitrate advice; shown on the card and in the status) |
| `/castmate-log` | yes | — | Your recent stream events (start, stop, errors) |
| `/castmate-install-deps` | yes | MANAGE_PLUGINS | Check ffmpeg; install the pinned static build into `<pluginData>/bin` only when the `dependencyInstall` setting contains exactly `install` (gate is cleared after success). |
| `/castmate-revoke-user <userId>` | yes | MANAGE_PLUGINS | Revokes one user's registration |
| `/castmate-revoke-all <confirm>` | no | MANAGE_PLUGINS | Revokes every registration |

Secrets are 32 random bytes (base64url), stored only as SHA-256 hashes in
`<dataPath>/registrations.json` (mode 0600). The plaintext is shown once and
cannot be recovered.

MediaMTX configuration is never written by the plugin. It is read via the REST
API only; `authMethod internal` + `user any` is reported as a warning in
`/castmate-status`.

## Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `maxStreams` | number | `6` | Max concurrent CastMate streams per voice channel |
| `ffmpegPath` | string | `""` | Optional ffmpeg override; empty = plugin `bin/ffmpeg`, then PATH |
| `dependencyInstall` | string | `""` | Safety gate for `/castmate-install-deps`: exactly `install` (auto-cleared on success) |
| `ffmpegDownloadUrl` | string | pinned per platform | Raw ffmpeg-static b6.1.1 asset URL |
| `ffmpegDownloadSha256` | string | pinned per platform | Expected SHA-256; nothing is written on mismatch |
| `ffprobeDownloadUrl` | string | pinned per platform | Raw ffprobe-static b6.1.1 asset URL |
| `ffprobeDownloadSha256` | string | pinned per platform | Expected SHA-256; nothing is written on mismatch |
| `ffmpegTimeoutMin` | number | `10` | Download timeout in minutes (1-60, else 10) |
| `maxBitrateKbps` | number | `0` | 0 = no limit; streams above the limit for ~15 s are stopped and blocked for 1 min |
| `stopOnLeave` | boolean | `true` | Stop a stream when its owner leaves voice |
| `followChannelSwitch` | boolean | `true` | Move the stream with its owner on channel switch |
| `pollIntervalMs` | number | `4000` | MediaMTX polling interval (ms) |
| `defaultProtocol` | enum | `rtmp` | Default ingest protocol shown in the UI |
| `allowedRoleIds` | string | `""` | Empty = everyone; otherwise comma-separated role ids allowed to see/join streams |

## Development

```bash
bun install   # needs the @sharkord/* packages (not published on npm)
bun test
bun run build
```

## Tech Stack

| Component | Version |
|-----------|---------|
| Runtime | Bun |
| Language | TypeScript |
| Streaming Server | MediaMTX 1.12.2 |
| NAT Traversal | CoTURN |
| Platform | Sharkord Plugin SDK 0.0.18 |
| Protocols | RTMP/SRT (publish), WHIP (publish), WebRTC/WHEP (consume) |

## Credits

Inspired by and based on infrastructure work by **[@flowftw](https://github.com/flowftw)**.

## License

Licensed under [CC BY-NC 4.0](LICENSE) — non-commercial use only.
