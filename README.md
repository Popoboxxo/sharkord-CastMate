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
- Auto-stop after N minutes without ingest (`idleTimeoutMinutes`, default 5, 0 = off)
- Fullscreen HLS viewer on the Streams page (Watch action, Esc to close)

## Settings

| Key | Default | What it does |
|-----|---------|--------------|
| `maxStreams` | 6 | Streams per voice channel |
| `ffmpegPath` | `ffmpeg` | ffmpeg binary for the `-c copy` bridge |
| `pollIntervalMs` | 4000 | How often MediaMTX is polled |
| `idleTimeoutMinutes` | 5 | Stop a stream after this many minutes without MediaMTX ingest; 0 disables |
| `defaultProtocol` | `rtmp` | Protocol suggested to streamers |

The viewer builds its HLS URL from `MEDIAMTX_PUBLISH_HOST` (or
`MEDIAMTX_HLS_HOST`) and `MEDIAMTX_HLS_PORT` (default 8888):
`http://<host>:8888/<path>/index.m3u8`. HLS playback needs a browser with
native HLS support (Safari/WebKit); elsewhere the viewer says so instead of
showing a black box.

## Commands (S1)

| Command | Ephemeral | Permission | What it does |
|---------|-----------|------------|--------------|
| `/castmate-me` | yes | — | Shows your path and whether a secret exists |
| `/castmate-regenerate` | yes | — | Creates/rotates your secret, shown exactly once |
| `/castmate-revoke` | yes | — | Revokes your own secret, keeps the path |
| `/castmate-status` | yes | — | MediaMTX reachability + your path |
| `/castmate-revoke-user <userId>` | yes | MANAGE_PLUGINS | Revokes one user's registration |
| `/castmate-revoke-all <confirm>` | no | MANAGE_PLUGINS | Revokes every registration |

Secrets are 32 random bytes (base64url), stored only as SHA-256 hashes in
`<dataPath>/registrations.json` (mode 0600). The plaintext is shown once and
cannot be recovered.

MediaMTX configuration is never written by the plugin. It is read via the REST
API only; `authMethod internal` + `user any` is reported as a warning in
`/castmate-status`.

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
| Protocols | RTMP/SRT (publish), WebRTC/WHEP (consume) |

## Credits

Inspired by and based on infrastructure work by **[@flowftw](https://github.com/flowftw)**.

## License

Licensed under [CC BY-NC 4.0](LICENSE) — non-commercial use only.
