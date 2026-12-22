# Deployment — sharkord-castmate

Standard-Checkliste für jedes Release (Teststack sandbox120, `~/stacks/sharkord`).

## 1. Build und Tests

```bash
bun test tests/unit
bun run build (erzeugt dist/sharkord-castmate)
```

Das Plugin-Archiv bleibt binary-frei; ffmpeg/yt-dlp werden bei Bedarf vom Plugin selbst installiert.

## 2. Ausrollen

```bash
tar czf /tmp/sharkord-castmate.tgz -C dist/sharkord-castmate .
scp /tmp/sharkord-castmate.tgz sandbox120:~/stacks/sharkord/plugins/sharkord-castmate.tgz
ssh sandbox120 'cd ~/stacks/sharkord && docker compose up -d && docker compose restart sharkord'
```

Vor dem Update `plugins/` sichern (nicht innerhalb von `plugins/`), Plugin-Update nur als `.tgz` ablegen — kein manuelles Entpacken.

## 3. Verifizieren

```bash
ssh sandbox120 'docker logs sharkord-compose | grep 'Plugin loaded: sharkord-castmate''
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4991/healthz   # 200
```

Admin-Befehle prüfen: /castmate-install-deps, /castmate-status, /castmate-log. ffmpeg/ffprobe: dependencyInstall=install setzen, /castmate-install-deps ausführen (Ziel <dataPath>/bin, optional ffmpegPath/ffmpegTimeoutMin). Publish-Auth: MediaMTX authMethod=http auf /mediamtx-auth. WHIP: MediaMTX `webrtc: yes` (Ports 8889/tcp, 8189/udp; Compose `WHIP_PORT`, `WEBRTC_UDP_PORT`).

## 4. Konventionen (Plugin-Suite)

- Admin-Befehle: `requires: MANAGE_PLUGINS` in der Registrierung **und** `isPluginAdmin(ctx, userId)` im Handler (`src/utils/permissions.ts`, Meldung `You do not have access to this command.`).
- Dependency-Schema: Settings `dependencyInstall` (Freigabe exakt `install`), `ffmpegDownloadUrl`, `ffmpegDownloadSha256`, `ffmpegPath`, `ffmpegTimeoutMin` (1–60, Default 10); Ziel `<dataPath>/bin`; Prüfungen HTTPS, SHA-256, `-version`, atomar 0755; Gate wird nach Erfolg geleert.
- CHANGELOG-Einträge als `## [x.y.z] - YYYY-MM-DD`; README Englisch, übrige Doku Deutsch; Commit-Messages Englisch.
