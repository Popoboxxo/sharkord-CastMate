# Anforderungen — sharkord-CastMate

> Einzige Quelle der Wahrheit für alle funktionalen und nicht-funktionalen Anforderungen.
> Gepflegt vom `requirements`-Agenten.
>
> **Format:** `| ID | Beschreibung | Kategorie | Priorität | Status |`
> **Status:** `OFFEN` · `IN ARBEIT` · `UMGESETZT` · `[OPEN]` (offene Frage)
>
> Credits: Inspiration und Basis-Infrastruktur von Florian Schumann (florian.schumann@mailbox.org)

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
| CMATE-001 | Das Plugin stellt sicher, dass ausschließlich Sharkord-User mit einer definierten Berechtigung (Rolle oder Permission) den Befehl `/castmate register` ausführen können. | Must | OFFEN |
| CMATE-002 | Der Befehl `/castmate register` erstellt für den aufrufenden User genau einen persistenten Stream-Pfad in der Form `/live/<username>`. | Must | OFFEN |
| CMATE-003 | Das Plugin generiert bei der Registrierung ein Passwort und speichert es ausschließlich als SHA256-Hash — niemals im Klartext in Datenbankeinträgen, Logausgaben oder Konfigurationsdateien. | Must | OFFEN |
| CMATE-004 | Das Plugin übermittelt die generierten Credentials (Stream-URL, Benutzername, Passwort) ausschließlich per Direktnachricht (DM) an den registrierenden User — keine Ausgabe in öffentliche Channels. | Must | OFFEN |
| CMATE-005 | Ein Admin-Command (`/castmate revoke <username>`) widerruft die Credentials eines einzelnen Users und löscht seinen Stream-Pfad aus der MediaMTX-Konfiguration. | Must | OFFEN |
| CMATE-006 | Ein Admin-Command (`/castmate revoke-all`) widerruft alle bestehenden User-Credentials gleichzeitig und setzt die MediaMTX-Konfiguration zurück. | Should | OFFEN |
| CMATE-007 | Ein User kann seine eigenen Credentials jederzeit per Command (`/castmate credentials`) erneut per DM anfordern — kein anderer User kann die Credentials eines anderen Users abrufen. | Must | OFFEN |
| CMATE-008 | Credentials sind persistent: ein Plugin-Neustart oder Container-Neustart darf gespeicherte Credentials nicht löschen. | Must | OFFEN |

---

## 2. Streaming (Publish/Subscribe)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-010 | Ein registrierter Sharkord-User kann seinen Stream über OBS via RTMP auf seinen persönlichen Pfad (`/live/<username>`) publizieren, authentifiziert mit seinen SHA256-gehashten Credentials. | Must | OFFEN |
| CMATE-011 | Ein registrierter Sharkord-User kann seinen Stream über OBS via SRT auf seinen persönlichen Pfad publizieren, authentifiziert mit seinen Credentials. | Should | OFFEN |
| CMATE-012 | Das Plugin erkennt automatisch, wenn ein Stream auf einem registrierten Pfad aktiv wird (über MediaMTX Webhook oder Polling), und löst intern ein Stream-Start-Event aus. | Must | OFFEN |
| CMATE-013 | Das Plugin erkennt automatisch, wenn ein aktiver Stream auf einem registrierten Pfad endet, und löst intern ein Stream-Stop-Event aus. | Must | OFFEN |
| CMATE-014 | Ein autorisierter Zuschauer kann einen aktiven Stream per WebRTC/WHEP im Browser konsumieren, ohne ein zusätzliches Plugin oder eine Desktop-Anwendung zu installieren. | Must | OFFEN |
| CMATE-015 | Gleichzeitig können maximal 6 Streams pro Voice-Channel aktiv sein. Dieser Grenzwert ist über eine Konfigurationsoption anpassbar. | Should | OFFEN |
| CMATE-016 | Wenn das Plugin aktiv ist, aber kein Voice-Channel geöffnet ist (MediaMTX läuft nicht), und ein User versucht, auf seinen Pfad zu publishen, benachrichtigt das Plugin den User per Channel-Nachricht oder DM mit einem verständlichen Hinweis, dass kein aktiver Voice-Channel vorliegt. Ist das Plugin nicht geladen, schlägt der Publish-Versuch ohne Plugin-Feedback fehl (OBS-Fehlermeldung genügt). | Must | OFFEN |
| CMATE-017 | Ein Stream-Link ist nur aufrufbar und lieferbar, wenn ein Voice-Channel aktiv ist und MediaMTX läuft — ohne aktiven Voice-Channel schlägt der Verbindungsaufbau zum Stream ab. | Must | OFFEN |

---

## 3. Docker-Infrastruktur

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-020 | MediaMTX wird als Docker-Container (Image `bluenviron/mediamtx:1.12.2`) über einen `docker-compose.yaml`-Stack betrieben. | Must | OFFEN |
| CMATE-021 | Das Plugin startet den MediaMTX-Docker-Stack automatisch, wenn der erste User einen Voice-Channel betritt. | Must | OFFEN |
| CMATE-022 | Das Plugin stoppt den MediaMTX-Docker-Stack automatisch, wenn der letzte User einen Voice-Channel verlässt und kein Stream mehr aktiv ist. | Must | OFFEN |
| CMATE-023 | CoTURN wird als Docker-Container im selben Stack betrieben und stellt TURN/STUN-Dienste für NAT-Traversal bei WebRTC-Verbindungen bereit. | Must | OFFEN |
| CMATE-024 | Nginx wird als Docker-Container im selben Stack als Reverse-Proxy vor MediaMTX betrieben und terminiert TLS (optional). | Should | OFFEN |
| CMATE-025 | Der Docker-Stack ist idempotent: mehrfaches Starten desselben Stacks führt nicht zu Fehler oder Datenverlust. | Must | OFFEN |
| CMATE-026 | Fehler beim Starten oder Stoppen des Docker-Stacks werden vom Plugin abgefangen, geloggt und führen nicht zu einem unkontrollierten Plugin-Absturz. | Must | OFFEN |
| CMATE-027 | Die MediaMTX-Konfigurationsdatei (`mediamtx.yaml`) wird vom Plugin dynamisch generiert — sie enthält ausschließlich registrierte User-Pfade mit ihren SHA256-gehashten Credentials. | Must | OFFEN |

---

## 4. Frontend (WebRTC/WHEP Viewer)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-030 | In Version 1 (v1) wird die MediaMTX Built-in Web-UI als Stream-Übersichtsseite genutzt — keine eigene UI erforderlich. | Must | OFFEN |
| CMATE-031 | Das Plugin postet automatisch einen stabilen, direkt anklickbaren Link in den Sharkord-Channel, wenn ein neuer Stream aktiv wird. | Must | OFFEN |
| CMATE-032 | Der Befehl `/castmate link` liefert den aktuellen Stream-Link für den eigenen Pfad jederzeit auf Anfrage, auch wenn kein Stream aktiv ist. | Must | OFFEN |
| CMATE-033 | [OPEN] In Version 2 (v2): Eine eigene Mini-Web-UI mit Stream-Grid ersetzt die MediaMTX Built-in Web-UI — Scope und Umsetzung noch offen. | [OPEN] | [OPEN] |

---

## 5. Plugin-Lifecycle (Sharkord SDK Integration)

| ID | Beschreibung | Priorität | Status |
|----|-------------|-----------|--------|
| CMATE-040 | Das Plugin implementiert die Sharkord Plugin SDK 0.0.18 Entry-Points `onLoad` und `onUnload` und startet/stoppt alle internen Dienste entsprechend. | Must | OFFEN |
| CMATE-041 | Beim `onUnload`-Event schließt das Plugin alle offenen Verbindungen, Streams und Prozesse sauber (graceful shutdown). | Must | OFFEN |
| CMATE-042 | Das Plugin reagiert auf das Sharkord-Event `voice:runtime_initialized`, um den Docker-Stack bei Bedarf zu starten. | Must | OFFEN |
| CMATE-043 | Das Plugin reagiert auf das Sharkord-Event `voice:runtime_closed`, um den Docker-Stack zu stoppen wenn keine aktiven Streams mehr vorhanden sind. | Must | OFFEN |
| CMATE-044 | Das Plugin registriert alle Commands (`/castmate register`, `/castmate credentials`, `/castmate link`, `/castmate revoke`, `/castmate revoke-all`) über die Sharkord SDK Command-API. | Must | OFFEN |
| CMATE-045 | Im Quellcode des Plugins sind Credits an Florian Schumann (florian.schumann@mailbox.org) als Kommentar sichtbar, der auf seine Inspiration und Basis-Infrastruktur hinweist. | Must | OFFEN |
| CMATE-046 | Das Plugin nutzt ausschließlich Bun-native APIs — keine Node.js-spezifischen Module oder `node:`-Präfix-Importe wo Bun-Äquivalente existieren. | Must | OFFEN |

---

*Letzte Aktualisierung: 2026-04-19 — requirements-Agent (CMATE-016, CMATE-017: offene Designfragen aufgelöst)*
