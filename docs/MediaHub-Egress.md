# MediaHub unter Egress Gate – Phase 3

Stand: 2026-12-07, Freebuff LOCAL. **Keine Produktionsfreigabe.**

## Maßgebliche Installation

Geprüft wurde die tatsächlich installierte Version unter
`%APPDATA%/webradio/plugins/mediahub`:

- Manifest-Version: **0.12.0**
- Main-Einstieg: `main.js`
- Renderer-Einstieg: `renderer.js`
- YT-Music-Bridge: `ytmusic-bridge.js` (benötigt `fs`, `http`, `readline`, `child_process`)
- Python-Helper: `ytmusic_helper.py`
- Permissions: `navigation`, `player`
- Capabilities: `http-origin`, `local-assets`, `external-origin`, `youtube-iframe`, `youtube-api`, `player`

Es wurde keine `dist`-Kopie als maßgeblich verwendet und **keine Datei im
installierten Plugin überschrieben**.

## MusicBrainz

Der Renderer von MediaHub 0.12.0 ruft MusicBrainz weiterhin direkt auf:

```
https://musicbrainz.org/ws/2/artist/?query=artist:"…"&fmt=json&limit=3
```

Dieser Aufruf wird nicht durch eine allgemeine CSP-Freigabe ermöglicht.
Stattdessen gibt es drei schmale, gekoppelte Komponenten:

1. `PluginViewHost` übergibt die Plugin-ID als zusätzliches Preload-Argument.
   Nur die MediaHub-View erhält die Kompatibilitätsbrücke.
2. `pluginViewPreload.js` ersetzt ausschließlich für exakt diese URL
   (`GET`, Origin `https://musicbrainz.org`, Pfad `/ws/2/artist/`) den
   `fetch`-Aufruf durch einen Broker-RPC. Andere URLs und Methoden werden
   nicht umgeleitet.
3. `PluginBroker` bietet `mediahub.musicBrainzArtistSearch` mit
   `permission: player` und `capability: external-origin`. Der Handler
   akzeptiert nur einen Künstlernamen, keine URL. Zusätzlich ist die Route
   hart an `pluginId === "mediahub"` und `kind === "renderer"` gebunden;
   ein fremdes Plugin mit `player + external-origin` wird abgewiesen.
4. `MusicBrainzService` baut die feste URL selbst und verwendet
   `PluginNetworkClient` mit exakter Origin, DNS-Prüfung, IP-Pinning,
   Redirect-Prüfung, Timeout und Größenlimit. MusicBrainz-Rate-Limit:
   maximal ein Request pro Sekunde über eine Queue.

Der Renderer erhält ausschließlich projizierte Artist-/Tag-Daten; keine
beliebige externe Origin und keine direkte Netzwerkfreigabe.

Nachweis: `node scripts/tests/musicbrainz-service.test.js` (6/6),
`scripts/tests/electron-musicbrainz-bridge.test.js` (3/3),
`scripts/tests/electron-musicbrainz-csp.test.js` (3/3, restriktive CSP,
sofortiger Renderer-fetch in einer BrowserWindow-Testseite) und ein echter
Live-Aufruf gegen MusicBrainz
(`Radiohead`, HTTP 200, drei Artists, Tags). Der Live-Aufruf hat keinen
Benutzeraccount und keine persönlichen Daten verwendet.

## YT-Music-Bridge

Die echte Bridge ist im Main-Plugin weiterhin **nicht** ausführbar:

- `main.js` lädt `./ytmusic-bridge` bereits beim Import.
- `ytmusic-bridge.js` benötigt `fs`, `http`, `readline` und `child_process`.
- `PluginWorkerRuntime` blockiert diese Built-ins.

Eine pauschale Freigabe dieser Module ist nicht zulässig. Ein sicherer
Sidecar müsste einen festen, nicht vom Plugin austauschbaren Helper unter
einer echten OS-Sandbox ausführen. Das hängt an Phase 4. Bis dahin gilt:

- MediaHub erhält beim Laden von `ytmusic-bridge.js` einen **reinen
  vm-Kompatibilitätsstub**. Er führt keinen Plugin-Code aus, öffnet keinen
  Port und gibt keine Rechte.
- `start()` meldet `{ available: false, reason: "secure-bridge-pending-phase-4" }`.
- MediaHub registriert seine Navigation und nutzt den dokumentierten
  klassischen Mixer-Fallback.
- Die echte YT-Music-Engine ist **NICHT DURCHGEFÜHRT / BLOCKIERT**, nicht
  „sicher angebunden“.

Die vom früheren Bridge-Lauf erzeugte `.runtime/ytmusic-bridge.json` wird
**nicht als Plugin-Asset ausgeliefert**: `PluginHttpServer` blockiert
Dot-Verzeichnisse lexikalisch **und** über den real aufgelösten Pfad.
Dadurch kann der Renderer auch über einen Junction/Symlink keinen veralteten
Token oder toten Port mehr kontaktieren, ohne dass eine Plugin-Datei gelöscht
oder überschrieben wird.

Nachweis: `node scripts/tests/ytmusic-bridge-compat.test.js` (4/4) und ein
echter Runtime-Start der installierten `main.js` (Navigation/Init erfolgreich,
Bridge meldet nicht verfügbar).

## YouTube-Wiedergabe

Die statischen YouTube-Origins bleiben exakt freigegeben; es gibt **keine**
`*.google.com`- oder `*.youtube.com`-Pauschalfreigabe. Die bisherige
Capability-Origin-Prüfung erlaubte allerdings automatisch Subdomains. Das
wurde korrigiert: Capability-Origins sind jetzt exakt.

### `youtube-media` (restriktive Nachprüfung, 2026-12-07)

Für die tatsächliche Medienauslieferung wurde eine eigene, nur bei
ausdrücklicher Manifest-Deklaration wirksame Capability `youtube-media`
eingeführt. Sie ist **keine** pauschale `googlevideo.com`-Freigabe:

- Voraussetzung ist die vollständige Kette
  `http-origin -> external-origin -> youtube-iframe -> youtube-media`.
- Nur `resourceType === "xhr"` und nur `GET`, `HEAD` oder `POST`.
- Nur der exakte Pfad `/videoplayback` (oder `/videoplayback/...`) auf einem
  Host mit der exakten Endung `.googlevideo.com`; der Basis-Host
  `googlevideo.com`, fremde Domains, private IPs und ähnliche Suffixe sind
  ausgeschlossen.
- Die Anfrage muss aus dem echten YouTube-Embed-Frame stammen:
  `details.frame.url` muss `https://www.youtube.com/embed/...` sein. Diese
  Eigenschaft wurde in Electron 44.4.1 mit einem echten Request gemessen;
  `initiator` war dort `null` und wird deshalb nicht verwendet.
- DNS-Auflösung und IP-Pinning bleiben beim Egress-Proxy; ohne Proxy wird
  die öffentliche Adresse vor der Verbindung geprüft.
- `media`-, `image`-, `script`- und `frame`-Zugriffe auf `googlevideo.com`
  bleiben blockiert. Ein direkter `<video>`-Zugriff auf die CDN ist damit
  nicht freigegeben; die echte Wiedergabe nutzt XHR/MSE.
- `youtube-media` wird nicht automatisch aus `youtube-iframe` abgeleitet.
  Die installierte MediaHub-0.12.0-`plugin.json` deklariert sie noch nicht;
  sie wurde **nicht** verändert. Für die echte Installation ist ein
  Plugin-Update mit sichtbarer Manifest-Zustimmung erforderlich.

**Echter Laufzeittest** (`npx electron scripts/tests/electron-youtube-media.test.js`):
11/11 bestanden. Verwendet wurde eine unveränderte Kopie der installierten
`player.html`, eine echte `WebContentsView`, eine persistente Session, der
echte `PluginEgressProxyWorker` mit Proxy-Authentifizierung und die
restriktive Policy. Beobachtet wurden unter anderem:

- `https://www.youtube.com/iframe_api` (script) und der Embed-Frame;
- `https://rr2---sn-...googlevideo.com/videoplayback` als `xhr`/`POST`,
  erlaubt ausschließlich über `youtube-media`;
- Wiedergabestatus `playing`, `isCurrentlyAudible()===true`, Pause,
  Fortsetzen und Wechsel auf ein zweites öffentliches Video;
- blockierte `googleads.g.doubleclick.net`- und
  `static.doubleclick.net`-Anfragen.

Nicht geprüft: Untertitel, Qualitätswahl, Vollbild und Live, weil die
installierte `player.html` dafür keine steuerbare API bereitstellt. Die
vollständige MediaHub-View-/Plugin-Lifecycle-Kette mit der realen
MediaHub-Oberfläche ist weiterhin **nicht** end-to-end ausgeführt.

## OAuth

Die bestehende Core-Architektur bleibt unverändert:

- Systembrowser statt eingebettetem Login,
- Loopback-Callback mit State und PKCE,
- verschlüsselte Speicherung über `CredentialManager`,
- Settings-only-IPC,
- Access-/Refresh-Tokens bleiben im Main-Prozess,
- keine Tokens in Renderer-Events, Logs oder Plugin-Daten,
- Logout entfernt die Token-Datei.

`scripts/tests/mediahub-oauth.test.js`: **20/20 bestanden**, darunter
PKCE/State, Callback-Ablehnung, Token-Projektion, Settings-Grenze und die
Prüfung, dass beide Seiten niemals Tokens, Codes oder Secrets nennen.
Ein echter Google-Account-Test wurde nicht durchgeführt und ist ohne
separate Freigabe nicht zulässig.

Der eingebettete Desktop-Client-Secret ist nach OAuth-Native-App-Modell
kein vertrauliches Server-Secret; PKCE und der Loopback-Callback bleiben
die maßgeblichen Schutzmechanismen. Er wird nicht an Plugins oder Renderer
weitergegeben.

## Streaming und Medien

Die Core-Wiedergabe über FFmpeg/StreamManager wurde nicht verändert.
Insbesondere wurden keine Range-Header, 206-Antworten, Content-Length,
MIME-Typen, Chunked-Transfer oder Backpressure-Pfade umgebaut. Der
Egress-Proxy bleibt bei CONNECT Ende-zu-Ende und puffert keine Bodies.

## Teststatus Phase 3

| Test | Status |
|---|---|
| MusicBrainz-Service (Unit) | BESTANDEN 6/6 |
| MusicBrainz-Preload/IPC (Electron) | BESTANDEN 3/3 |
| MusicBrainz unter restriktiver CSP | BESTANDEN 3/3 |
| MusicBrainz-Live-Aufruf | BESTANDEN (manuell, ohne Konto) |
| YT-Bridge-Kompatibilitätsstub | BESTANDEN 4/4 |
| MediaHub-Runtime-Init mit Stub | BESTANDEN |
| Echte YT-Music-Engine | BLOCKIERT (Phase 4) |
| YouTube-`youtube-media`-Policy (Node) | BESTANDEN 15/15 |
| YouTube-Wiedergabe/CDN (echtes Electron, WebContentsView + Egress-Proxy) | TEILWEISE BESTANDEN: Wiedergabe, `isCurrentlyAudible`, Pause/Fortsetzen, Medienwechsel; Untertitel/Qualität/Vollbild/Live nicht durchgeführt |
| MediaHub-Plugin-Lifecycle/echte Oberfläche | NICHT DURCHGEFÜHRT |
| OAuth (Unit) | BESTANDEN 20/20 |
| OAuth mit echtem Konto | NICHT DURCHGEFÜHRT |
| MediaHub-Player-Unit | BESTANDEN 10/10, 4 übersprungen (Renderer nicht im Repo) |
| Streaming-Regression | BESTANDEN (bestehende Suite) |
| PluginHttpServer Dotfile-/Realpath-Block | BESTANDEN 27/27 |

## Offene Punkte

1. Sichere YT-Music-Engine erst nach Phase-4-Sidecar/OS-Sandbox.
2. `youtube-media` muss bei einer echten MediaHub-Verteilung in der
   `plugin.json` sichtbar deklariert und vom Nutzer bestätigt werden; die
   installierte 0.12.0 wurde nicht verändert.
3. Echter OAuth-Account-Test nur mit separater Freigabe.
4. Client-Secret-Handling bei einer späteren öffentlichen Verteilung prüfen.
5. Untertitel, Qualitätswahl, Vollbild und Live benötigen eine steuerbare
   Player-Schnittstelle und ein geeignetes öffentliches Testangebot.
6. Die vollständige MediaHub-View-/Plugin-Lifecycle-Kette ist offen.

---

## Phase 3 – Status (2026-12-08)

- Die Capability `youtube-media` bleibt eigenständig und wird nur über den
  Broker/Policy-Pfad geprüft; sie entsteht nicht aus `youtube-iframe`.
- Alle Plugin-Views benötigen ein Egress-Profil; MediaHub ist davon nicht
  ausgenommen.
- Die installierte MediaHub-Version 0.12.0 deklariert `youtube-media` nach
  dem bisherigen Stand nicht. Ein Update-/Migrationsweg im Quellpaket ist
  **NICHT DURCHGEFÜHRT**; die installierte Version wurde nicht manuell
  überschrieben. Ohne Quellpaket keine stille Rechteausweitung.
- MusicBrainz läuft über den Core-Service; echte YouTube-Wiedergabe,
  Untertitel, Qualität, Vollbild und Live sind in dieser Umgebung
  **NICHT AUSREICHEND NACHGEWIESEN** (kein Testkonto/Netzwerkfreigabe).
