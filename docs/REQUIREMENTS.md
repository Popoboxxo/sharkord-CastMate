# Anforderungen — sharkord-CastMate

> Einzige Quelle der Wahrheit für alle funktionalen und nicht-funktionalen Anforderungen.
> Gepflegt vom `requirements`-Agenten.
>
> **Format:** `| ID | Beschreibung | Kategorie | Priorität | Status |`
> **Status:** `OFFEN` · `IN ARBEIT` · `UMGESETZT` · `[OPEN]` (offene Frage)
>
> Credits: Inspiration und Basis-Infrastruktur von Florian Schumann (florian.schumann@mailbox.org)
>
> **SDK-Stand: Plugin-SDK 2 / Sharkord v0.0.33.** Die Anforderungen sind gegen die echten
> Typen aus `packages/plugin-sdk/src` geprüft, nicht gegen die Doku. Was sich dadurch
> geändert hat, steht in §6; die daraus folgenden Entscheidungen in §7.

---

## Legende

| Abkürzung | Bedeutung |
|-----------|-----------|
| Must      | Pflicht für nächste Release |
| Should    | Angestrebt, kann geschoben werden |
| Could     | Nice-to-have, kein Blocker |
| [OPEN]    | Offene Designfrage, noch nicht entschieden |

---

## 1. Authentifizierung & Autorisierung

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-001 | Das Plugin stellt sicher, dass ausschließlich Sharkord-User mit einer definierten Berechtigung (Rolle oder Permission) den Befehl `/castmate register` ausführen können — in SDK 2 über `requires?: Permission` an der Command-Registrierung, nicht über eine eigene Prüfung im Handler. | Must | OFFEN |
| CMATE-002 | Der Befehl `/castmate register` erstellt für den aufrufenden User genau einen persistenten Stream-Pfad. Pfadform: siehe **D6**. | Must | [OPEN] |
| CMATE-003 | Das Plugin generiert bei der Registrierung ein Passwort. Speicherung: siehe **D4** (Hash vs. Klartext hängt am gewählten Ingest, §6.3). | Must | [OPEN] |
| CMATE-004 | Die generierten Credentials werden ausschließlich an den registrierenden User übermittelt — nie in einen öffentlichen Channel. In SDK 2 ist `ephemeral: true` an der Command-Registrierung die naheliegende Variante (Antwort nur für den Aufrufer, nichts wird im Channel gespeichert); DM ist die Alternative. | Must | [OPEN] |
| CMATE-005 | Ein Admin-Command (`/castmate revoke <username>`) widerruft die Credentials eines einzelnen Users und entfernt seinen Stream-Pfad. | Must | OFFEN |
| CMATE-006 | Ein Admin-Command (`/castmate revoke-all`) widerruft alle bestehenden User-Credentials gleichzeitig. | Should | OFFEN |
| CMATE-007 | Ein User kann seine eigenen Credentials jederzeit erneut anfordern (`/castmate credentials`) — kein anderer User kann die Credentials eines anderen Users abrufen. | Must | OFFEN |
| CMATE-008 | Credentials sind persistent: ein Plugin- oder Container-Neustart darf gespeicherte Credentials nicht löschen. In SDK 2 ausschließlich unter `ctx.dataPath` (Plugin-Ordner wird bei Updates neu geschrieben), nicht unter `ctx.path`. | Must | OFFEN |

---

## 2. Streaming (Publish/Subscribe)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-010 | Ein registrierter Sharkord-User kann seinen Stream über OBS via RTMP auf seinen persönlichen Pfad publizieren, authentifiziert mit seinen Credentials. Ingest-Weg: siehe **D3**. | Must | [OPEN] |
| CMATE-011 | Ein registrierter Sharkord-User kann seinen Stream über OBS via SRT publizieren, authentifiziert mit seinen Credentials. | Should | OFFEN |
| CMATE-012 | Das Plugin erkennt automatisch, wenn ein Stream auf einem registrierten Pfad aktiv wird, und löst intern ein Stream-Start-Event aus. | Must | OFFEN |
| CMATE-013 | Das Plugin erkennt automatisch, wenn ein aktiver Stream auf einem registrierten Pfad endet, und löst intern ein Stream-Stop-Event aus. | Must | OFFEN |
| CMATE-014 | Ein autorisierter Zuschauer kann einen aktiven Stream per WebRTC/WHEP im Browser konsumieren, ohne ein zusätzliches Plugin oder eine Desktop-Anwendung zu installieren. | Must | OFFEN |
| CMATE-015 | Gleichzeitig können maximal 6 Streams pro Voice-Channel aktiv sein. Der Grenzwert ist über ein Setting (`type: "number"`) anpassbar. | Should | OFFEN |
| CMATE-016 | Wenn das Plugin aktiv ist, aber kein Voice-Channel geöffnet ist, und ein User versucht zu publizieren, benachrichtigt das Plugin ihn mit einem verständlichen Hinweis. | Must | OFFEN |
| CMATE-017 | Ein Stream-Link ist nur aufrufbar und lieferbar, wenn ein Voice-Channel aktiv ist — ohne aktiven Voice-Channel schlägt der Verbindungsaufbau ab. | Must | OFFEN |
| CMATE-018 | **[NEU]** Das Plugin erzeugt den Ingest über `ctx.voice.createStream(options)` und bekommt einen `TExternalStreamHandle` zurück; die WebRTC-Seite läuft über `ctx.voice.createWebRtcTransport(channelId)` auf dem Router des Channels. Beide werfen, wenn der Channel keine laufende Voice-Runtime hat — das ist der technische Träger für CMATE-017. | Must | OFFEN |

---

## 3. Infrastruktur

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-020 | Ingest-Infrastruktur (RTMP/SRT-Endpunkt). Ob das ein MediaMTX-Container ist, entscheidet **D3** — SDK 2 bringt `ctx.voice.createStream`/`createWebRtcTransport` mit, damit ist ein eigener MediaMTX-Stack nicht mehr zwingend. | Must | [OPEN] |
| CMATE-021 | Start des Ingest-Stacks beim ersten Voice-Beitritt → **ersetzt durch** Reaktion auf `voice:runtime_initialized` (CMATE-042) bzw. entfällt, wenn D3 den Host-Weg wählt. | Must | [OPEN] |
| CMATE-022 | Stopp des Ingest-Stacks beim Verlassen des letzten Users → **ersetzt durch** `voice:runtime_closed` (CMATE-043) bzw. entfällt mit D3. | Must | [OPEN] |
| CMATE-023 | CoTURN für NAT-Traversal — nur nötig, wenn WebRTC außerhalb der Host-Transporte terminiert wird (D3). | Must | [OPEN] |
| CMATE-024 | Nginx als TLS-Reverse-Proxy — optional, nur mit eigener Ingest-Infrastruktur (D3). | Should | [OPEN] |
| CMATE-025 | Ein etwaiger Docker-Stack ist idempotent: mehrfaches Starten führt nicht zu Fehler oder Datenverlust. | Must | OFFEN |
| CMATE-026 | Fehler beim Start/Stopp von Infrastruktur werden abgefangen und geloggt (`ctx.logger.error`) und stürzen das Plugin nicht ab. | Must | OFFEN |
| CMATE-027 | Eine etwaige Ingest-Konfiguration wird vom Plugin generiert und enthält ausschließlich registrierte Pfade. Format der Credentials: **D4**. | Must | [OPEN] |

**Wichtig:** Ein Plugin darf **keinen Docker-Container spawnen**. Infrastruktur gehört als
Compose-Sidecar neben den Host. CMATE-021/022 sind deshalb keine Plugin-Pflichten mehr,
sondern Lifecycle-Reaktionen im Plugin plus externe Infrastruktur.

---

## 4. Frontend (WebRTC/WHEP Viewer)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-030 | In Version 1 wird die MediaMTX Built-in Web-UI als Stream-Übersichtsseite genutzt — keine eigene UI erforderlich. Nur gültig, wenn D3 den MediaMTX-Weg wählt. | Must | [OPEN] |
| CMATE-031 | Das Plugin postet automatisch einen stabilen, direkt anklickbaren Link in den Sharkord-Channel, wenn ein neuer Stream aktiv wird. | Must | OFFEN |
| CMATE-032 | Der Befehl `/castmate link` liefert den aktuellen Stream-Link für den eigenen Pfad jederzeit auf Anfrage, auch wenn kein Stream aktiv ist. | Must | OFFEN |
| CMATE-033 | [OPEN] In Version 2: eigene Mini-Web-UI mit Stream-Grid. In SDK 2 über den `pages`-Export statt `FULL_SCREEN` (deprecated). Scope: **D5**. | [OPEN] | [OPEN] |

---

## 5. Plugin-Lifecycle (Sharkord SDK 2)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-040 | Das Plugin exportiert die SDK-2-Entry-Points als **benannte Exports**: `onLoad(ctx: PluginContext<C>)` (Pflicht), `onUnload(ctx: UnloadPluginContext)`, `onUpgrade(ctx: UpgradePluginContext, info: TUpgradeInfo)`. **Kein `PluginConfig`, kein Default-Export** — der Host macht `await import()` und verlangt `mod.onLoad`/`mod.onUnload` als Funktionen. | Must | OFFEN |
| CMATE-041 | `onUnload` schließt alle offenen Verbindungen, Streams und Prozesse sauber (graceful shutdown). Registrierungen (Commands, Actions, Event-Handler) räumt der Host ab; eigene Timer, Sockets und Datei-Handles nicht. | Must | OFFEN |
| CMATE-042 | Das Plugin reagiert auf `voice:runtime_initialized` (Payload `{ channelId: number }`), um Ingest-Infrastruktur bei Bedarf zu starten. | Must | OFFEN |
| CMATE-043 | Das Plugin reagiert auf `voice:runtime_closed` (Payload `{ channelId: number }`), um Ingest-Infrastruktur zu stoppen, wenn keine aktiven Streams mehr vorhanden sind. | Must | OFFEN |
| CMATE-044 | Alle Commands werden über `ctx.commands.register({ name, description, args?, requires?, ephemeral?, executes })` registriert — **`executes`, nicht `execute`**, und ohne Typ-Parameter am Aufruf (Name, Args und Rückgabe leiten sich aus dem Contract ab). | Must | OFFEN |
| CMATE-045 | Im Quellcode sind Credits an Florian Schumann (florian.schumann@mailbox.org) als Kommentar sichtbar. | Must | OFFEN |
| CMATE-046 | Das Plugin nutzt ausschließlich Bun-native APIs — keine `node:`-Präfix-Importe, wo Bun-Äquivalente existieren. | Must | OFFEN |
| CMATE-047 | **[NEU]** Persistenz ausschließlich über `ctx.dataPath` (Dateien), `ctx.storage` (KV) oder `ctx.userData` (pro User). `ctx.path` existiert weiter, ist aber der Plugin-Ordner und wird bei Updates neu geschrieben — kein Datenort. | Must | OFFEN |
| CMATE-048 | **[NEU]** Der Client-Teil ruft Server-Actions über `executePluginAction(pluginId, actionName, payload)` auf — **drei** Argumente; die v1-Form mit zwei Argumenten löst in v2 nichts auf. | Must | OFFEN |
| CMATE-049 | **[NEU]** Settings nutzen die Typen `string \| number \| boolean \| secret \| enum \| channel \| role`. `select` existiert nicht; `enum` braucht `options`. | Must | OFFEN |

---

## 6. Was SDK 2 gegenüber 0.0.18 verändert (verifiziert)

Alle Angaben gegen `packages/plugin-sdk/src` und `packages/shared/src` in Sharkord **v0.0.33**.

### 6.1 Entry-Point
`onLoad` ist Pflicht und typisiert als `PluginContext<C>`; `UnloadPluginContext` und
`UpgradePluginContext` sind eigene, abgespeckte Contexts. `onUpgrade` läuft **vor** `onLoad`,
wenn sich die Version geändert hat; ein `throw` dort stoppt den Load und der Upgrade wird
beim nächsten Start wiederholt. Einen Typ `LoadPluginContext` gibt es nicht.

### 6.2 Commands und Permissions
`register<K extends keyof TContractCommands<C> & string>` — der Name muss ein Key des
Contracts sein, wenn einer deklariert ist. `requires?: Permission` ersetzt eigene
Rechteprüfungen. `ephemeral?: boolean` macht die Antwort privat: nichts wird im Channel
gespeichert, nur der Aufrufer sieht sie.

### 6.3 Voice-API — der eigentliche Architektur-Unterschied
SDK 2 stellt die Voice-Schicht direkt bereit:

```ts
ctx.voice.getRouter(channelId): Router<AppData>            // wirft ohne laufende Voice-Runtime
ctx.voice.createWebRtcTransport(channelId): Promise<WebRtcTransport<AppData>>
ctx.voice.createStream(options: TCreateStreamOptions): TExternalStreamHandle
ctx.voice.getListenInfo(): { ip: string; ... }
```

Damit kann ein Plugin einen externen Stream **in den Router des Channels** einspeisen und
über den WebRTC-Port des Servers verteilen („receiving media (a WHIP ingest, say) needs no
extra ports"). Die v1-Annahme „MediaMTX + CoTURN + Nginx als Docker-Stack, vom Plugin
gestartet" ist damit **nicht mehr die einzige Option** — und ein Docker-Spawn aus dem Plugin
ist ohnehin tabu.

### 6.4 Events
`voice:runtime_initialized` und `voice:runtime_closed` existieren in v2 mit Payload
`{ channelId: number }` — CMATE-042/043 bleiben gültig. Ebenfalls vorhanden:
`voice:producer_added`, `voice:producer_removed`, `voice:state_updated`,
`user:joined_voice`, `user:left_voice`, `setting:set`.
Nicht vorhanden: `settings:changed`, `voice:user_joined`.

### 6.5 Persistenz und Logging
`ctx.path` (Plugin-Ordner, wird bei Updates neu geschrieben) · `ctx.dataPath` (überlebt
Updates, wird mit dem Plugin entfernt) · `ctx.storage` · `ctx.userData`.
`ctx.log`/`ctx.debug`/`ctx.error` sind `@deprecated` → `ctx.logger.*`.

---

## 7. Offene Entscheidungen

| ID | Frage | Optionen | Empfehlung |
|----|-------|----------|------------|
| **D3** | Ingest-Weg | **A** MediaMTX als Compose-Sidecar (RTMP/SRT stabil, OBS-freundlich) · **B** nur `ctx.voice.createStream` + WHIP-Ingest (kein Docker, aber OBS braucht WHIP-Plugin) | **A**, weil OBS RTMP/SRT out of the box kann; B als späterer Zusatz |
| **D4** | Credential-Übermittlung und -Speicherung | **A** `ephemeral: true` am Command · **B** DM | **A** — in v2 vorgesehen, kein DM-Risiko |
| **D5** | Viewer-UI | **A** MediaMTX Built-in-UI · **B** eigenes Stream-Grid über `pages`-Export | **A** für v1, B erst wenn D3 auf A steht und die UI wirklich stört |
| **D6** | Pfadform | **A** `/live/<username>` · **B** `/live/<userId>-<slug>` | **B** — Usernames ändern sich, UserIds nicht |
| **D7** | Credential-Speicherung technisch | **A** Klartext im generierten Ingest-Config (nötig, wenn der Ingest das Passwort prüfen muss) · **B** SHA256-Hash, nur falls der Ingest Hashes akzeptiert | offen — hängt an D3; CMATE-003 formuliert es deshalb bewusst nicht mehr fest |

---

*Letzte Aktualisierung: 2026-12-07 — requirements-Agent (Portierung auf Plugin-SDK 2 / Sharkord v0.0.33;
CMATE-018/047/048/049 ergänzt, CMATE-020–024/027/030/033 auf Entscheidungen D3–D7 umgestellt).*

*Vorherige Aktualisierung: 2026-04-19 (CMATE-016, CMATE-017: offene Designfragen aufgelöst).*
