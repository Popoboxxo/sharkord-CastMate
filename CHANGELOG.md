# Changelog

## 0.1.2

### Added

- Setting `idleTimeoutMinutes` (number, default 5, 0 = disabled): a stream whose
  MediaMTX path reports no active publisher (path missing, or no publisher
  source and no advancing received bytes) is stopped after that many minutes,
  through the same stop path `/castmate-stop` uses. The log message states that
  MediaMTX reported no ingest and after how many minutes - never "live". The
  idle bookkeeping is cleared when ingest resumes and on plugin unload.
- Fullscreen viewer on the Streams page: every row has a "Watch" action that
  opens an HLS overlay (`http://<host>:8888/<path>/index.m3u8`, host/port from
  `publishHost` / `hlsHost` and `hlsPort` / `MEDIAMTX_HLS_PORT`), with a close
  button and Esc handling. A playlist that does not load is shown as an error
  line with the URL instead of a silent black box.

## 0.1.1

### Fixed

- `/castmate-start` (and the `start` action) no longer claims a stream is live
  just because a bridge was requested. MediaMTX `/v3/paths/list` is the single
  truth: without a live ingest path the answer names the exact OBS settings
  (RTMP server, stream key, SRT alternative) instead of a success message.
- When the path is missing on MediaMTX, it is created/repaired as a publisher
  path via `PATCH /v3/config/paths/patch/<name>`; the answer is checked, a
  failure is reported with its error.
- Badge/topbar (`status` action) filter `own`, stream list and counts by the
  same `/v3/paths/list` answer, so the UI cannot show live while the command
  says otherwise. A registry entry whose path went away is shown as "ingest
  not connected", not as live.
- `isMediaMtxReachable` no longer contains a check that is always true
  (`paths.length >= 0`).

### Investigated

- `Voice runtime not found for channel ID 1` comes from the host voice API
  (`ctx.voice.getState` / `createWebRtcTransport` / `getRouter` for a channel
  without a live voice runtime). CastMate already treats it as a state
  (`voiceReady: false` plus hint, debug log) instead of an error - no patch
  needed.

## 0.1.0

- Initial S2 release: per-user stream paths, MediaMTX ingest polling, ffmpeg
  bridge into the Sharkord voice router, per-channel limit, client slots.
