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

- Per-user persistent stream paths (`/live/<username>`)
- OBS-compatible publishing via RTMP/SRT
- Browser-based consumption via WebRTC/WHEP (no extra software)
- Credentials delivered privately via DM
- MediaMTX Docker stack auto-starts/stops with voice channel activity
- Up to 6 concurrent streams per channel (configurable)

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

Inspired by and based on infrastructure work by **Florian Schumann** (florian.schumann@mailbox.org).

## License

Licensed under [CC BY-NC 4.0](LICENSE) — non-commercial use only.
