# Changelog

## [0.3.15] - 2026-12-23

### Added

- Producer-Video-Diagnose: `sampleProducerHealth` aggregiert `inbound-rtp` (packets/bytes/framesDecoded/score); 10-s-Diagnose auf `info`-Ebene, Fehler wenn `packets > 0` aber `framesDecoded === 0`.

## [0.3.14] - 2026-12-23

### Added

- **WHIP as second ingest path (H):** `whipUrl` endpoint (`http://<host>:8889/<path>/whip`),
  `WHIP publish` in `/castmate-regenerate` (with `user`/`pass` query) and placeholder in `/castmate-me`,
  `publish.whip` in the status action + settings row in the client.
- **Fail before allocating (G):** `startStream` preflights the resolved ffmpeg binary and returns
  an actionable message before any stream slot is taken when ffmpeg is unusable.

### Fixed

- Auth hook: WebRTC/WHIP sends an explicit empty `password` field; the query-string `pass`
  fallback now applies when the password field is blank (WHIP publishes were rejected with
  `missing secret`).


## [0.3.13] - 2026-12-22

### Added

- Settings `ffprobeDownloadUrl` and `ffprobeDownloadSha256` (pinned raw ffprobe-static b6.1.1 defaults); ffprobe install uses them after the same HTTPS/SHA-256 checks.
- README "Settings" section; `DEPENDENCIES.md` canonical table + guard test (`tests/unit/dependencies-doc.test.ts`).

## [0.3.12] - 2026-12-22

### Changed

- **Suite-Standard (siehe STANDARD.md):** Quellcode in Ordner strukturiert (`src/services/`, `src/commands/handlers.ts`,
  `src/actions/handlers.ts`), Actions heissen `castmate:status|start|stop|paths`, Settings-Texte deutsch,
  Log-Praefix `[sharkord-castmate]`, `errorMessage`-Util, `clampNumber` fuer Timeout/Bitrate,
  `DEPENDENCIES.md` + `STANDARD.md` aufgenommen.
- `tsc` wieder fehlerfrei (VoiceApi-Cast, Mock-Typ im Test).

[0.3.11] - 2026-12-22

### Changed

- **Dependency schema matches the plugin suite**: `autoInstallFfmpeg` is replaced
  by the safety gate `dependencyInstall` (must contain exactly `install`); new
  settings `ffmpegDownloadUrl` and `ffmpegDownloadSha256` (pinned raw
  ffmpeg-static b6.1.1 asset for the server platform). Downloads only happen
  with the gate armed, after HTTPS/SHA-256/`-version` checks; failed checks
  write nothing.
- `/castmate-ffmpeg` is renamed to `/castmate-install-deps` (MANAGE_PLUGINS,
  ephemeral, admin check inside the handler); on success it clears the gate.
  Automatic install on load now also requires the gate; otherwise the log
  points to the command.
- ffmpeg/ffprobe now live in `<pluginData>/bin` (was plugin data root) and the
  installer core is shared as `src/services/dependency-install.ts`.
- Settings wording: `allowedRoleIds` text is English like the rest.

### Fixed

- `handleFfmpeg` checks MANAGE_PLUGINS itself instead of relying on `requires` only.

## 0.3.10

### Fixed

- `castmate-status` / UI probe recognised none of the new publish auth: it
  warned for any `authMethod` other than `internal`. `authMethod: http` is now
  verified when the auth address points at the plugin hook
  (`/mediamtx-auth`); anything else still warns.

## 0.3.9

### Fixed

- Publish auth hook answers with a JSON object (`{}`) instead of plain text;
  the sidecar parses the hook body as JSON (claims map) and logged
  "cannot unmarshal string" for every allowed publish.

## 0.3.8

### Added

- **Stream log per user** (last 50 entries, repeat-counted): start, stop,
  cooldown and error reasons. Shown on the card (last 3) and via
  `/castmate-log` — the streaming app only shows a generic connection error.
- **Bitrate ceiling** (`maxBitrateKbps`, 0 = off): samples the producers every
  5 s, stops a stream that stays above the limit for 3 checks (~15 s), blocks
  the streamer for 60 s with the reason.
- **Lifecycle settings**: `stopOnLeave` (end the stream when its owner leaves
  voice) and `followChannelSwitch` (move a stream with its streamer into the
  new voice channel — ingest untouched, bridge rebuilt). With follow on, a
  channel switch's leave+join is debounced by 5 s. `user:kicked`, `user:banned`
  and `user:deleted` stop streams too.
- **Share Screen permission check**: starting/watching a stream (manual or
  auto) requires `SHARE_SCREEN` globally and in the target channel.
- **ffmpeg self-provisioning**: `autoInstallFfmpeg` (default on) installs a
  pinned static build (release b6.1.1, sha256 + byte length verified, atomic
  temp + rename, 0755) into the plugin data directory when no usable ffmpeg
  is found; matching ffprobe installed alongside for the codec probe.
  `ffmpegTimeoutMin` (1–60, default 10) bounds each download; download runs in
  the background and the manager picks up the new binary without a reload.
  `/castmate-ffmpeg` (MANAGE_PLUGINS) probes and triggers installation.
- **Publish auth hook** (`POST /plugins/sharkord-castmate/mediamtx-auth`):
  verifies `publish` requests against the stored secret hash (timing-safe);
  read/playback/API stay open. `/castmate-regenerate` now returns the OBS
  server + stream key including `?user=<path>&pass=<secret>`, stops the local
  bridge and kicks active publisher connections for that path (MediaMTX API).
  MediaMTX config example:
  `authMethod: http`, `authHTTPAddress: http://sharkord:4991/plugins/sharkord-castmate/mediamtx-auth`,
  `authHTTPExclude: [{action: api}, {action: metrics}, {action: pprof}]`.

### Changed

- `ffmpegPath` default is empty: empty resolves to plugin data directory, then
  PATH (an explicit path is used as given).
- Status snapshot carries `log`, `blocked` and `maxBitrateKbps`.

## 0.3.7

- **Quality choice** (`/castmate-quality [hoch|mittel|niedrig]`): per-user preset
  stored in `quality.json`; the card shows `preset · WxH@fps`, the status answer
  carries the OBS values (`quality`), and the command prints the full OBS advice
  (resolution, fps, video/audio bitrate). No server-side transcoding — MediaMTX
  passes through what OBS sends.
- **Discoverability**: the page is labelled **CastMate** instead of "Streams"
  (same name as plugin/command prefix).

## 0.3.6

Port from stream-with-friends restored on the 0.3.x line (the 0.3.0 refactor had
dropped it while main 0.2.0 still carried it; merging would have deleted the
four features):

- **Presence-based viewer count and peak** (who is really in the voice channel;
  the streamer never counts, rejoin does not double, peak survives leaves) —
  status streams now show `viewers`, `peakViewers`, `durationSeconds`.
- **Role-restricted streams** (`allowedRoleIds` setting, comma separated, empty
  = everyone): status hides streams from foreign roles; voice join is refused
  via `hooks.onBeforeVoiceJoin` when active.
- **Live ping and stop summary** into the stream channel (on real ingest start
  and when a bridge stops: duration, peak, viewer names).
- **HLS viewer URL** (`hlsUrl` on status streams and publish, built from
  MediaMTX publish host / `MEDIAMTX_HLS_HOST` / `MEDIAMTX_HLS_PORT`, default
  8888) and a "▶ HLS öffnen" link in the Streams list.
- **Status hint** when a stream is registered but nobody is in the channel
  ("Stream ready, but nobody is in this channel …").
- Removed the self-referencing `node_modules` symlink that main tracked by
  accident.

Tests: 174 pass / 0 fail (includes ported viewer, viewer-state and
port-stream-features tests).

## 0.2.0

Port of stream-with-friends (0.4.2) into CastMate. That plugin never had a
media path - it printed an RTMP URL and counted viewers, but no picture ever
reached the channel. CastMate has the path, so the four capabilities that were
only in stream move here and stream gets retired.

- **Presence-based viewer count and peak.** Who is really in the voice channel
  is what counts: the streamer is never a viewer, a rejoin does not count
  twice, and the peak survives leaves. The MediaMTX reader count is only a
  fallback while no presence tracking runs yet. Status and the Streams page
  show viewers, peak and duration.
- **Role-restricted streams** (`allowedRoleIds`, comma separated, empty =
  everyone). Visibility is filtered per caller, the live ping and the summary
  are suppressed for streams the restriction hides, and `onBeforeVoiceJoin`
  refuses a join while such a stream runs (moderator moves stay free).
- **Live ping on real ingest.** One message per session, and only after
  MediaMTX reports a publisher - never when a user merely receives their URL.
- **Stop summary.** Duration, peak and who watched, only when a stream really
  ran.
- **Aliases** `/stream-start`, `/stream-stop`, `/stream-info` call the same
  code paths as the castmate commands.

Also fixes a latent bug: `onLoad` never registered the runtime, so `onUnload`
had nothing to shut down.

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
