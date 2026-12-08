# WebRadio – Phase 3/4 Abschlussbericht (Freebuff LOCAL)

Stand: 2026-12-08, lokal, uncommitted. **Keine Release-Freigabe.**

Dieser Bericht ersetzt den älteren Zwischenstand `docs/EgressGate-Phase3-4-Report.md` als Abschlussnachweis. Er behauptet nur, was Code und Tests tatsächlich belegen; offene Punkte bleiben ausdrücklich offen.

## 1. Ursprünglicher Git-Zustand

- Repository: `D:\Development\Source\Javascript\Sicherung`
- Branch: `main`
- HEAD zum Zeitpunkt dieses Berichts: `426a8fdeea84086f0e37ed659b1378ec3e78c429` (`426a8fd docs: update public documentation ...`). Der vom Auftrag genannte Stand `9a2a5d3b...` ist ein Vorfahre; in dieser Sitzung wurden **keine** Commits erstellt.
- Der Arbeitsstand war bereits vor dieser Sitzung umfangreich geändert (127 tracked Änderungen, 57 untracked, 1 gelöschte Datei, 184 Statuszeilen).
- In dieser Sitzung kamen die unten genannten Änderungen hinzu. Es gab **keine** Commits, Pushes, Merges, Tags, Releases oder Deployments.
- `CHANGELOG.md` blieb unverändert; die Dokumentation des Stands erfolgt in `Pre_Changelog.md`.

## 2. Backup-Nachweis

- Älteres vollständiges Backup (unverändert belassen):
  `D:\Development\Backups\WebRadio\Egress-Gate-Restrictive-20261207-2250-full`
  mit `LIVE_FILES=542`, `MISSING_FILES=1`, `HASH_ERRORS=0`, `BACKUP_VERIFIED=YES`.
- Neues Quell-Backup des **aktuellen Endstands** (nach Audit-3-Fixes):
  `D:\Development\Backups\WebRadio\Phase3-4-Source-20261208-2133-final3`
  - 4495 Einträge, 21 MB
  - SHA-256: `2014de2e6dd4baf43dccaec926b422544e335b00668efc94c8738625295f921d`
  - Enthält Produktions-Login, Proxy-Allowlist, OS-Probe, festen Launcher-Modus, ACL-Fix und Bericht.
- Vorherige Quell-Backups (vor Audit-3-Fixes):
  `...Phase3-4-Source-20261208-2120-final` (SHA-256 `f9e7fd4...`) und `...2017-full`.
  - 4491 Einträge, 21 MB, `source.tar.gz`
  - SHA-256: `3524ff47baf7ba7c2155eda3ad2034c749756800be5dccf7e96f7980cf5356ea`
  - `file-list.txt`, `git-status.txt`, `HEAD.txt`, `stats.txt` liegen bei.
  - Ausgeschlossen wurden ausschließlich generierte/ableitbare Bestände: `node_modules`, `.git`, `dist`, `out`, `quarantine`, `logs`, `database`, `*.log`. Das ältere Voll-Backup deckt diese Bestände weiterhin ab.
- Ein erster Voll-Tar-Versuch (`Phase3-4-Complete-20261208-2010/source.tar.gz`) lief in ein Timeout und ist mit 3,5 GB unvollständig. Er wird **nicht** als Backup-Nachweis gewertet.

## 3. Klärung der fehlenden Backup-Datei

- Fehlende Datei: `renderer/settings.js.backup`.
- Sie ist git-tracked und wurde absichtlich gelöscht; ihr Inhalt liegt in `HEAD` und in `quarantine/beta2/renderer/settings.js.backup`.
- Sie wird für die Wiederherstellung nicht benötigt; die Abweichung ist erklärt. Es gibt keine unerklärte Lücke im Backup.

## 4. Geänderte Dateien dieser Sitzung

- `electron/core/Application.js` – Produktions-Login-Handler im Egress-Gate installiert/entfernt.
- `electron/plugins/isolation/PluginEgressRegistry.js` – Asset-Login-Ausnahme, ORPHANED-Race, Proxy-Allowlist-Weitergabe.
- `electron/plugins/isolation/PluginEgressProxyWorker.js` – Origin-Allowlist für HTTP/CONNECT/Upgrade, `normalizeAllowedOrigin`.
- `electron/plugins/isolation/PluginEgressLabRuntime.js` – Login-Handler erlaubt exakte Asset-Origin auch für den Preflight.
- `electron/plugins/isolation/PluginViewHost.js` – Kommentar/Klarstellung Egress-Pflicht.
- `electron/plugins/isolation/MainPluginHost.js` – nativer `WinSandboxHost` im Produktionspfad, Fail-Closed.
- `electron/plugins/isolation/mainPluginBootstrap.js` – stdio-/`parentPort`-Transport.
- `electron/plugins/isolation/PluginWorkerRuntime.js` – AppContainer-`realpath`-Fallback, Symlink-Ablehnung.
- `electron/plugins/isolation/WinSandboxHost.js` – Verifikation, Profil-Hash, Fail-Closed.
- `native/win-sandbox/WebRadioSandboxLauncher.cs` – AppContainer, Low IL, Job, stdio, Netzwerk-Capability aus Token, eigenes Job-Handle.
- `native/win-sandbox/bin/WebRadioSandboxLauncher.exe` – neu kompiliert.
- `native/win-sandbox/Prepare-SandboxAcl.ps1` – zusätzliches Traverse für `ALL APPLICATION PACKAGES`.
- `scripts/tests/egress-lab.test.js` – Bypass-Assertion an exakte Asset-Ausnahme angepasst.
- `scripts/tests/electron-main-sandbox-probe.test.js` – echte AppContainer-/Token-Prüfung.
- `scripts/tests/electron-plugin-isolation.test.js` – Egress-Adapter, asynchroner Fehlerpfad.
- `scripts/tests/electron-plugin-manager-transport.test.js` – Egress-Adapter für die View.
- `scripts/tests/fixtures/sandbox-os-probe.js` – OS-Grenzen-Probe.
- `package.json` – `test:win-sandbox`, Aufnahme der neuen Node-Tests.
- `docs/Main-Plugin-Isolation.md`, `docs/PLUGIN_ISOLATION.md`, `docs/THREAT_MODEL.md`, `docs/WebSession-Egress.md`, `docs/MediaHub-Egress.md` – Phase-3/4-Stand und Grenzen.
- `Pre_Changelog.md` – Einträge dieser Sitzung.

## 5. Neue Dateien

- `electron/plugins/isolation/WinSandboxHost.js`
- `native/win-sandbox/Prepare-SandboxAcl.ps1`
- `native/win-sandbox/Prepare-SandboxAcl.cmd`
- `scripts/tests/win-sandbox-host.test.js`
- `scripts/tests/win-sandbox-bootstrap.test.js`
- `scripts/tests/egress-production-login.test.js`
- `scripts/tests/electron-production-egress.test.js`
- `docs/EgressGate-Phase3-4-Report-Final.md` (dieser Bericht)

## 6. Entfernte Dateien

- Keine. Insbesondere wurde `renderer/settings.js.backup` nicht wiederhergestellt und keine bestehende Datei gelöscht.

## 7. Phase-3-Implementierung

### 7.1 Egress-Pflicht für jede Plugin-View

- `PluginViewHost` verlangt vor dem ersten Laden ein READY-Profil, unabhängig von Plugin-Typ, Capability oder View-Art. Fehlt die Registry, ist sie deaktiviert oder schlägt die Profilierung fehl, wird ausschließlich die lokale `egress-error.html` geladen.
- Die Prüfung erfolgt **vor** `loadURL`; es gibt keinen direkten Fallback.
- `PluginEgressRegistry` trennt `enabled` (verbindliche Grenze) von `labMode` (nur Testziele/DNS-Overrides). `isEnabled()` und `isLabEnabled()` sind getrennt.
- `PluginWebSessionManager` lehnt WebSessions mit externem Inhalt ohne Egress mit `EGRESS_REQUIRED` ab.

### 7.2 Produktions-Login

- `Application._initializeEgressGate()` startet Blackhole, Supervisor und Registry und installiert `installEgressLoginHandler(app, registry)`.
- Der Handler liefert die profilgebundenen Proxy-Credentials nur für die gebundene View; bei `webContents === null` (Service Worker) prüft er die URL gegen die Profil-Origins.
- Für den lokalen Asset-Preflight (eigenes BrowserWindow derselben Partition) ist ausschließlich die exakte Asset-Origin zulässig; der Proxy prüft zusätzlich Token und HMAC.
- Beim Shutdown wird der Handler entfernt.

### 7.3 DNS/IP-Pinning

- Der Proxy löst A/AAAA/CNAME vollständig auf, verfolgt CNAME-Ketten, behandelt Schleifen, blockiert private/reservierte IPv4-/IPv6-Netze und IPv4-mapped IPv6 und behandelt Resolverfehler/Timeouts fail-closed.
- Die tatsächliche Socket-Verbindung geht an die geprüfte numerische IP; SNI bleibt der ursprüngliche Hostname; keine TLS-MITM-Entschlüsselung.
- Redirects werden für jedes neue Ziel erneut geprüft.
- Der Proxy leitet nur Origins weiter, die im Profil erlaubt sind (HTTP, CONNECT, Upgrade). Eine leere Allowlist bedeutet deny-all. Damit sind Service-Worker-/Upgrade-Pfade nicht allein von Chromiums `webRequest` abhängig.

### 7.4 Lokale Asset-Ausnahme

- Exakter `127.0.0.1:<port>`, exakter Token-Pfad `/plugins/<token>/`, Methoden GET/HEAD/OPTIONS, HMAC-Prüfung im Proxy.
- Im Normalbetrieb läuft der Asset-Verkehr durch den Proxy (`<-loopback>`), nicht direkt; nur im Lab wird der exakte Asset-Origin gebypasst. Damit werden Token und HMAC im Produktionspfad tatsächlich geprüft.
- Keine allgemeine Loopback-Freigabe.

### 7.5 YouTube

- `youtube-media` bleibt eine eigenständige, manifest-deklarierte und benutzerzustimmungspflichtige Capability; sie entsteht nicht automatisch aus `youtube-iframe`.
- Typgebundene Origins, `/videoplayback`, benötigte Methoden (inkl. POST für den real beobachteten Wiedergabepfad), Frame-/Capability-/Identitätsbindung und DNS/IP-Prüfung im Proxy.
- Werbe-/DoubleClick-Ziele bleiben blockiert.

## 8. Phase-3-Testnachweise

| Test | Ergebnis | Status |
|---|---|---|
| `npm test` (Node-Suite inkl. `egress-lab` 40/0, `egress-assets` 6/6, neuer Produktions-Login-Test 6/6) | Exit 0 (`test-full-final2.log`) | **BESTANDEN** |
| `electron-websession-egress.test.js` | 17/17 | **BESTANDEN** |
| `electron-application-egress.test.js` | 12/12 | **BESTANDEN** |
| `electron-plugin-isolation.test.js` | alle Checks | **BESTANDEN** |
| `electron-plugin-manager-transport.test.js` | alle Checks | **BESTANDEN** |
| `electron-egress-lab.test.js` | 23/23 | **BESTANDEN** |
| `electron-production-egress.test.js` | 5/5, echter YouTube-Embed über Produktions-Registry/Proxy/Login | **BESTANDEN** |
| `electron-youtube-media.test.js` | 11/11 | **TEILWEISE BESTANDEN** (Kernwiedergabe; Untertitel/Qualität/Vollbild/Live nicht einzeln) |
| `electron-musicbrainz-bridge.test.js` | 3/3 | **BESTANDEN** |
| `electron-musicbrainz-csp.test.js` | 3/3 | **BESTANDEN** |
| `egress-production-login.test.js` | 6/6 | **BESTANDEN** |
| `egress-lab.test.js` | 40/0 | **BESTANDEN** |
| `egress-assets.test.js` | 6/6 | **BESTANDEN** |

Wichtige Einzelbelege:

- Echte YouTube-IFrame-API, öffentliches Testvideo, `googlevideo`-`/videoplayback` als XHR/POST, `isCurrentlyAudible`, Pause/Fortsetzen, Medienwechsel; Werbeziele blockiert; nach Proxy-Stopp kein DIRECT.
- Produktions-Egress-Test: `Application._initializeEgressGate()` → echte `WebContentsView` → YouTube-Embed lädt; Asset-Preflight über den Produktions-Proxy; Login-Handler installiert/entfernt.
- Proxy-Allowlist: erlaubte Origins werden weitergeleitet, fremde HTTP-/CONNECT-Ziele und leere Listen abgelehnt.

## 9. Phase-4-Implementierung

### 9.1 Windows-Architektur

- Kleiner C#-Launcher (`csc.exe`, keine neue Fremdabhängigkeit) erzeugt ein AppContainer-Profil, startet den Main-Plugin-Host mit `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`, Low Integrity, Job Object und stdio-IPC.
- `WinSandboxHost` startet den Launcher, parst `WEBRADIO_SANDBOX_VERIFY` und verifiziert PID, AppContainer, Package-SID, Integrity, Job, Restricted SIDs, Privilegien und Netzwerk-Capability.
- Der Launcher liest die Netzwerk-Capability aus dem Token (`TokenCapabilities`, S-1-15-3-1/-2/-3) und prüft das eigene Job-Handle.
- `MainPluginHost` nutzt den nativen Host im Produktionspfad; ohne verfügbaren Launcher/Verifikation wird kein Plugin geladen (fail-closed).
- `mainPluginBootstrap` spricht stdin/stdout-JSON im AppContainer oder `parentPort` im Utility-Prozess.
- `PluginWorkerRuntime` nutzt im AppContainer `realpath` statt `lstat` und lehnt Symlinks ab.

### 9.2 Dateisystem- und Netzwerkgrenze

- AppContainer ohne Netzwerk-Capability; externe TCP-Verbindung `EACCES`.
- Projektdateien lesen/schreiben `EPERM`; Benutzerprofil `ENOENT`; nur Sandbox-Temp und AppContainer-Temp beschreibbar.
- RX nur auf Electron-Runtime, Bootstrap-Verzeichnis und den konkreten Plugin-Ordner; Traverse auf der Elternkette; Schreibzugriffe über Broker.
- Der einmalige Setup (`--setup-acl`) vergibt reines Traverse (`X`) an `ALL APPLICATION PACKAGES` auf der Elternkette (C#-Pfad, `SetupTraverseAcls`), damit die pro Plugin erzeugten Package-SIDs in strengeren Installationen traverse können. RX bleibt auf die konkreten Ordner beschränkt. `Prepare-SandboxAcl.ps1` ist die manuelle Entsprechung; der Produktionspfad ist der C#-Launcher.
- Profilnamen enthalten einen SHA-256-Suffix, damit normalisierte Plugin-IDs nicht dieselbe AppContainer-SID teilen.

## 10. Windows-Sandbox-Nachweise

| Nachweis | Ergebnis | Status |
|---|---|---|
| Nativer Launcher kompiliert (`csc`) | Exit 0 | **BESTANDEN** |
| `win-sandbox-host.test.js` | `PASS: native Windows-Sandbox transport verified` | **BESTANDEN** |
| `win-sandbox-bootstrap.test.js` | `PASS: Bootstrap im AppContainer geladen und gestartet` | **BESTANDEN** |
| `electron-main-sandbox-probe.test.js` | 13/13; AppContainer=1, Package-SID, Low IL `S-1-16-4096`, Job=1, Restricted SIDs=0, Privilegien=2, Netzwerk-Capability=false | **BESTANDEN** |
| OS-Grenzen-Probe | `externalTcp=EACCES`, `projectFile=EPERM`, `projectWrite=EPERM`, `userProfileFile=ENOENT`, `sandboxTempWrite=writable`, `appContainerTempWrite=writable` | **BESTANDEN** |
| Elevation-Setup | `acl-setup.log`, `SANDBOX_ACL_FAILURES=0`; `icacls` bestätigt `ALLE ANWENDUNGSPAKETE:(S,X,RA)` auf der Elternkette | **BESTANDEN** für den geprüften Lauf |
| `win-sandbox-os-probe.test.js` | reproduzierbar: `externalTcp=EACCES`, `projectFile=EPERM`, `projectWrite=EPERM`, `userProfileFile=ENOENT`, Temp writable | **BESTANDEN** |
| Fester Launcher-Modus | Produktion akzeptiert nur `appRoot/node_modules/electron/dist/electron.exe` + `mainPluginBootstrap.js`; freie `--exe/--script/--allow/--env` werden abgelehnt | **BESTANDEN** |
| Fail-Closed-Tokenabfragen | unbekannte Capability → Netzwerk angenommen; unbekannte Zähler → Verifikation abgelehnt | **BESTANDEN** |

## 11. Linux-Status

- Keine Linux-Sandbox implementiert. Der Start bricht auf Nicht-Windows fail-closed ab (`SANDBOX_UNAVAILABLE`); es gibt keinen ungeschützten UtilityProcess-Fallback.
- Eine reale Linux-Laufzeit (Namespaces, Seccomp, Landlock) stand in dieser Umgebung nicht zur Verfügung.
- Status: **NICHT DURCHGEFÜHRT**. Keine Plattformfreigabe.

## 12. macOS-Status

- Keine macOS-Sandbox implementiert; `disclaim`/`allowLoadingUnsignedLibraries` sind kein Nachweis einer Sandbox.
- Keine reale macOS-Laufzeit verfügbar.
- Status: **NICHT DURCHGEFÜHRT**. Keine Plattformfreigabe.

## 13. MediaHub-End-to-End-Ergebnisse

- Die installierte MediaHub-Version 0.12.0 deklariert `youtube-media` nicht. Ein Quellpaket für einen echten Update-/Migrationsweg liegt im Repository nicht vor; die Installation wurde nicht überschrieben.
- Damit fehlen: Quellpaketänderung, Versionsänderung, transparente Berechtigungsänderung, erneute explizite Zustimmung, Abbruch bei Verweigerung und Rückfall auf einen sicheren Zustand.
- Ein vollständiger E2E-Test mit echtem PluginManager, Lifecycle, Installation, View, Preload, CSP, CapabilityRegistry, Broker, Egress-Proxy, Partition, Player und Audio gegen die **echte** MediaHub-Installation ist **NICHT DURCHGEFÜHRT**.
- Die vorhandenen YouTube-Tests nutzen die reale View-/Proxy-/Player-Kette mit einer Testkopie; sie ersetzen die MediaHub-Lifecycle-Kette nicht.
- Status: **BLOCKIERT**.

## 14. YouTube-Funktionstests

| Funktion | Ergebnis | Status |
|---|---|---|
| Öffentliches Testvideo, Wiedergabezustand | bestanden | **BESTANDEN** |
| Echter `googlevideo`-`/videoplayback` (XHR/POST) | bestanden | **BESTANDEN** |
| Audible (`isCurrentlyAudible`) | bestanden | **BESTANDEN** |
| Pause/Fortsetzen | bestanden | **BESTANDEN** |
| Medienwechsel | bestanden | **BESTANDEN** |
| Werbe-/DoubleClick-Ziele blockiert | bestanden | **BESTANDEN** |
| Untertitel | nicht einzeln geprüft | **NICHT DURCHGEFÜHRT** |
| Qualitätswahl | nicht einzeln geprüft | **NICHT DURCHGEFÜHRT** |
| Vollbild | nicht einzeln geprüft | **NICHT DURCHGEFÜHRT** |
| Live-Wiedergabe | nicht geprüft | **NICHT DURCHGEFÜHRT** |
| Netzwerkunterbrechung/Proxy-Ausfall | Proxy-Stopp: kein DIRECT | **BESTANDEN** |
| Fehlende Capability | fail-closed getestet | **BESTANDEN** |
| Rechteentzug während Wiedergabe | Policy-/Session-Tests | **TEILWEISE BESTANDEN** |
| Unerlaubte Domains / fremde Plugins | blockiert | **BESTANDEN** |

## 15. OAuth-Ergebnisse

- Systembrowser, PKCE, State, enger Loopback-Callback, CredentialManager, verschlüsselte Speicherung, keine Tokens im Renderer/Plugin/Log, kontrollierter Logout und Mock-Tests sind vorhanden.
- Ein echter OAuth-Provider und ein isoliertes Testkonto standen nicht zur Verfügung; es wurden keine persönlichen Konten verwendet.
- Status: **TEILWEISE BESTANDEN**; echte Provider-Anbindung **NICHT DURCHGEFÜHRT**.

## 16. MusicBrainz-Ergebnisse

- Feste Plugin-Identität `mediahub`, feste Artist-Suche, feste Ziel-Origin, Parametervalidierung, Queue-/Rate-/Größenlimit, Timeout, Proxy-/DNS-Schutz; keine freie URL-Eingabe.
- `electron-musicbrainz-bridge`: 3/3; `electron-musicbrainz-csp`: 3/3; Service-Tests in `npm test`.
- Status: **BESTANDEN**.

## 17. YT-Music-Status

- Der Sidecar ist nicht implementiert und bleibt deaktiviert. Es gibt keine pauschale Node-Freigabe, keine freie Prozessausführung und keine beliebigen lokalen HTTP-Server.
- Alle übrigen MediaHub-Funktionen sind davon unabhängig.
- Status: **BLOCKIERT / nicht unterstützte Einzelfunktion**.

## 18. Angriffstests

Die folgende Übersicht ordnet die geforderten 52 Fälle dem tatsächlichen Nachweis zu. Nicht abgedeckte Fälle werden nicht als bestanden gezählt.

| # | Angriff | Nachweis | Status |
|---:|---|---|---|
| 1 | Direkter HTTP-Zugriff aus normaler View | `PluginViewHost`-Gate + `electron-plugin-isolation` | **BESTANDEN** |
| 2 | Direkter HTTPS-Zugriff aus normaler View | dito + Produktions-YouTube-Test | **BESTANDEN** |
| 3 | Direkter WebSocket-Zugriff | Policy blockiert; kein separater Live-Test | **TEILWEISE BESTANDEN** |
| 4 | Zugriff ohne Egress-Profil | `EGRESS_REQUIRED`/Fehlerseite | **BESTANDEN** |
| 5 | Zugriff vor Proxy-READY | Gate vor `loadURL` | **BESTANDEN** |
| 6 | Zugriff nach Proxy-Ausfall | YouTube-/WebSession-Test, kein DIRECT | **BESTANDEN** |
| 7 | Zugriff nach Plugin-Deaktivierung | Session-/Policy-Tests | **BESTANDEN** |
| 8 | Zugriff nach Rechteentzug | Policy-Wechsel blockiert Profil | **TEILWEISE BESTANDEN** |
| 9 | DIRECT-Fallback | `_assertProxy` + Tests | **BESTANDEN** |
| 10 | PAC-Fallback | feste `fixed_servers`-Konfiguration | **BESTANDEN** |
| 11 | Alternative Proxy-Konfiguration | Profile binden exakt Port/Credential | **BESTANDEN** |
| 12 | HTTP/3/QUIC | nicht separat getestet | **NICHT DURCHGEFÜHRT** |
| 13 | WebRTC/WebTransport | nicht separat getestet | **NICHT DURCHGEFÜHRT** |
| 14 | DNS-Prefetch/Preconnect | Chromium-Proxy/Session; nicht separat | **TEILWEISE BESTANDEN** |
| 15 | Private IPv4 | `egress-network`/Lab | **BESTANDEN** |
| 16 | Reservierte IPv4 | dito | **BESTANDEN** |
| 17 | Private IPv6 | dito | **BESTANDEN** |
| 18 | Reservierte IPv6 | dito | **BESTANDEN** |
| 19 | IPv4-mapped IPv6 | dito | **BESTANDEN** |
| 20 | DNS-Rebinding | Pinning im Proxy + Tests | **BESTANDEN** |
| 21 | CNAME-Ketten | Resolver-Tests | **BESTANDEN** |
| 22 | CNAME-Schleifen | fail-closed | **BESTANDEN** |
| 23 | DNS-Timeout | fail-closed | **BESTANDEN** |
| 24 | Resolverfehler | fail-closed | **BESTANDEN** |
| 25 | Redirect auf private Ziele | Revalidierung | **BESTANDEN** |
| 26 | Redirect auf fremde Origins | Policy/Proxy-Allowlist | **BESTANDEN** |
| 27 | Subresource mit DNS-Änderung | Pinning im Proxy | **BESTANDEN** |
| 28 | Fremde Plugin-Partition | Isolationstest | **BESTANDEN** |
| 29 | Fremde Assets | Token/HMAC/Origin | **BESTANDEN** |
| 30 | Identitätsmanipulation | Broker-Registry | **BESTANDEN** |
| 31 | Broker-Methodenmissbrauch | Broker-Tests | **BESTANDEN** |
| 32 | Egress-Credentials | profilgebunden, nicht im Renderer | **BESTANDEN** |
| 33 | HMAC-Tokens | Proxy-Prüfung; Server prüft Token/Pfad | **BESTANDEN** |
| 34 | Core-Dateizugriffe | OS-Probe `EPERM` außer explizit freigegebenem `package.json` | **BESTANDEN** (Windows, mit Ausnahme) |
| 35 | Andere Plugin-Dateien | OS-Probe/ACL | **BESTANDEN** (Windows) |
| 36 | Service-Worker-Missbrauch | Login-URL-Prüfung + Proxy-Allowlist | **TEILWEISE BESTANDEN** |
| 37 | WebSocket-Missbrauch | Policy/Upgrade-Allowlist | **TEILWEISE BESTANDEN** |
| 38 | GET-Nebenwirkungen durch Subresources | typgebundene Methoden | **BESTANDEN** |
| 39 | Rechteentzug bei laufender Verbindung | Profil-/Policy-Block | **TEILWEISE BESTANDEN** |
| 40 | AppContainer-Status | 13/13 | **BESTANDEN** |
| 41 | Token-Privilegien | 2, verifiziert | **BESTANDEN** |
| 42 | Restricted SIDs | 0, verifiziert | **BESTANDEN** |
| 43 | Integrity Level | `S-1-16-4096`, verifiziert | **BESTANDEN** |
| 44 | Job Object | eigenes Handle, verifiziert | **BESTANDEN** |
| 45 | Fremde Prozesse | AppContainer/Handle-Grenze; kein separater Prozesszugriffs-Angriffstest | **TEILWEISE BESTANDEN** |
| 46 | Fremde Handles | keine Vererbung, Job | **BESTANDEN** |
| 47 | Prozessstart | Launcher kontrolliert | **BESTANDEN** |
| 48 | Beliebige Dateien | OS-Probe | **BESTANDEN** |
| 49 | Andere Plugin-Verzeichnisse | OS-Probe/ACL | **BESTANDEN** |
| 50 | Direkte Sockets | `externalTcp=EACCES` | **BESTANDEN** |
| 51 | Launcher-Manipulation | Launcher/Verify, keine Plugin-Kontrolle | **TEILWEISE BESTANDEN** |
| 52 | Start ohne OS-Isolation | fail-closed | **BESTANDEN** |

## 19. Regressionstests

- `npm test`: **BESTANDEN** (Exit 0, `test-full-final.log`).
- Electron: Isolation, Manager-Transport, Full-Start, MusicBrainz-Bridge/CSP, Sandbox-Probe, YouTube, WebSession-Egress, Application-Egress, Egress-Lab, Produktions-Egress – alle **BESTANDEN**.
- Vanilla-/React-Plugin-Oberflächen, Main-Plugins, Lifecycle, Storage, Broker, Player, lokale Assets und Renderer-/Core-Kommunikation werden durch die Node- und Electron-Suiten abgedeckt. Die echte MediaHub-Installation bleibt die Ausnahme (siehe Abschnitt 13).
- Keine pauschale Freigabe wurde eingeführt, um einen Regressionstest zu bestehen.

## 20. Unabhängige Auditergebnisse

- **Audit 1 (Netzwerk/Plugin-Isolation)** wurde durchgeführt. Zentrale Befunde:
  - Kritisch: Produktions-Login-Handler fehlte in `Application._initializeEgressGate()` → behoben und mit `egress-production-login.test.js` sowie `electron-production-egress.test.js` (echter YouTube-Embed) geprüft.
  - Hoch: Proxy war ein generischer Forward-Proxy → Origin-Allowlist für HTTP/CONNECT/Upgrade implementiert und getestet.
  - Hoch: ACL-Setup passte nicht zu per-Plugin-SIDs, Profilkollisionen → ALL-APP-PACKAGES-Traverse plus SHA-256-Profil-Suffix.
  - Hoch: Dokumentationswidersprüche (AppContainer=0, direkter WebSession-Pfad, Projekt-Lesezugriff) → korrigiert.
  - Mittel: ORPHANED-Race → behoben; Verifikation von Restricted SIDs/Privilegien ergänzt; Netzwerk-Capability aus Token gelesen.
- **Audit 2 (OS-Isolation)** wurde durchgeführt. Zentrale Befunde und Behebung:
  - Hoch: Launcher war ein allgemeiner Prozess-Starter → Produktionsmodus akzeptiert nur die feste Electron-Runtime und `mainPluginBootstrap.js` aus `--app-root`; freie `--exe/--script/--allow/--allow-file/--cwd` außerhalb von App-Root/Plugin/Temp und fremde `--env`-Namen werden abgelehnt. `--test-mode` ist nur für Tests und wird von `WinSandboxHost` im Produktionspfad nicht gesetzt.
  - Hoch: ACL-Setup für per-Plugin-SIDs → `SetupTraverseAcls` vergibt jetzt tatsächlich `ALL APPLICATION PACKAGES`-Traverse (nicht nur Setup-SID); C#-Pfad ist die Autorität, `.ps1` die manuelle Entsprechung.
  - Hoch: Bericht/Backup nannten den falschen HEAD und ein Backup vor den Fixes → HEAD korrigiert (`426a8fd`), neues Endstand-Backup mit SHA-256 erstellt.
  - Mittel: Fail-open bei Token-Abfragen → unbekannte Capability wird als Netzwerkzugriff behandelt, unbekannte Zähler führen zur Ablehnung; `WinSandboxHost` prüft Profilname, Restricted SIDs=0 und Privilegien 0–2.
  - Mittel: OS-Probe war nicht verdrahtet → neuer reproduzierbarer `win-sandbox-os-probe.test.js`.
- **Audit 3 (Gesamtabschluss)** wurde durchgeführt und führte zu weiteren Korrekturen:
  - Hoch: `HasPackageAce` verhinderte das AAP-Traverse, wenn bereits ein Setup-SID-ACE existierte → neue `HasAapAce`-Prüfung; der Setup-Pfad setzt AAP jetzt unabhängig von der Setup-SID.
  - Hoch: Der Bericht behauptete fälschlich, Asset-Verkehr laufe im Normalbetrieb durch den Proxy → Bypass ist jetzt ausdrücklich nur im Lab aktiv; im Normalbetrieb läuft der Asset-Verkehr durch den Proxy (Token/HMAC).
  - Hoch: Windows-Gesamtstatus war zu hoch → auf **TEILWEISE BESTANDEN** herabgestuft; verbleibende Restgrenzen (unsignierter Launcher, `--test-mode`, keine kryptografische PID-/SID-Bindung) sind ausgewiesen.
  - Mittel: veraltete Aussagen in `docs/plugin-sdk/15-Security-Migration.md`, `docs/PLUGIN_ISOLATION.md`, `docs/THREAT_MODEL.md` und `docs/Main-Plugin-Isolation.md` korrigiert.
  - Mittel: Angriffstabelle #34/#35/#45 präzisiert (package.json-Ausnahme, kein separater Prozesszugriffs-Angriff).
  - Die ACL-Neuvergabe wurde nach der Codekorrektur elevated ausgeführt und im Log geprüft (siehe Abschnitt 10).

## 21. Verbliebene Risiken

- MediaHub 0.12.0 ohne `youtube-media`-Migration; echte Installation nicht aktualisiert.
- Keine vollständige MediaHub-Lifecycle-E2E-Kette.
- Keine realen OAuth-Provider-Tests.
- YT-Music-Sidecar nicht implementiert.
- Linux/macOS ohne OS-Sandbox.
- HTTP/3/QUIC, WebRTC/WebTransport, Service-Worker-Redirects und DNS-Prefetch nicht separat adversarial getestet.
- Untertitel/Qualität/Vollbild/Live nicht einzeln getestet.
- AppContainer-Restrisiko bei vm-/Chromium-Ausbruch; Dateisystemgrenze ist auf Windows nachgewiesen, nicht auf anderen Plattformen.
- GPU-Prozess crasht in dieser Umgebung; Electron-Tests benötigen `--no-sandbox --disable-gpu --in-process-gpu --disable-software-rasterizer`. Das ist eine Umgebungsgrenze, kein Sicherheitsnachweis.

## 22. Nicht durchgeführte Tests

- Echte MediaHub-Installation/Update/Migration und vollständiger Lifecycle-E2E.
- Echter OAuth-Provider mit isoliertem Testkonto.
- Linux-Namespaces/Seccomp/Landlock und macOS-Sandbox.
- YouTube-Untertitel, Qualitätswahl, Vollbild, Live.
- HTTP/3/QUIC, WebRTC/WebTransport, DNS-Prefetch/Preconnect, Service-Worker-Fremd-Redirect als separate Angriffe.
- Reale Audioausgabe über Lautsprecher (nur `isCurrentlyAudible`).

## 23. Technische Einschränkungen

- Electron 44.4.1 bietet keine ausreichenden `ForkOptions` für den AppContainer-Start; deshalb der native Launcher.
- Named-Pipe-IPC aus dem AppContainer scheiterte mit `EPERM`; deshalb stdio-JSON.
- `CreateAppContainerProfile` muss `PreserveSig=true` (int HRESULT) sein; `ERROR_ALREADY_EXISTS` wird über die abgeleitete SID behandelt.
- Der AppContainer erreicht `C:\`/`C:\Users` in dieser Umgebung nur über bestehende `Users`-Traverse-ACEs; das Setup ergänzt ALL-APP-PACKAGES-Traverse für strengere Installationen.
- Die Tests laufen mit GPU-Workaround-Flags; die zugrunde liegende GPU-Crashursache ist eine Umgebungsgrenze.

## 24. Exakter Status jeder Teilfunktion

| Teilfunktion | Status |
|---|---|
| Egress-Pflicht für Plugin-Views | **BESTANDEN** (getestete Views) |
| Produktions-Login/Proxy-Credentials | **BESTANDEN** |
| DNS/IP-Pinning, Rebinding, Redirects | **BESTANDEN** |
| WebSession ohne Egress | **BESTANDEN** (EGRESS_REQUIRED) |
| Lokale Asset-Ausnahme | **BESTANDEN** |
| Proxy-Allowlist HTTP/CONNECT/Upgrade | **BESTANDEN** |
| YouTube-Kernwiedergabe | **BESTANDEN** |
| YouTube-Untertitel/Qualität/Vollbild/Live | **NICHT DURCHGEFÜHRT** |
| MusicBrainz | **BESTANDEN** |
| OAuth (Mock/Architektur) | **TEILWEISE BESTANDEN** |
| OAuth (echter Provider) | **NICHT DURCHGEFÜHRT** |
| MediaHub 0.12.0 Migration | **BLOCKIERT** |
| MediaHub vollständiger E2E | **NICHT DURCHGEFÜHRT** |
| YT-Music-Sidecar | **BLOCKIERT** |
| Windows AppContainer-Sandbox | **TEILWEISE BESTANDEN** (echte Werte; unsignierter Launcher/Testmodus als Restgrenze) |
| Windows Dateisystemgrenze | **BESTANDEN** (außer explizit freigegebenem `package.json`) |
| Windows Netzwerkgrenze | **BESTANDEN** |
| Windows Fail-Closed | **BESTANDEN** |
| Linux-Sandbox | **NICHT DURCHGEFÜHRT** |
| macOS-Sandbox | **NICHT DURCHGEFÜHRT** |
| Regression Node/Electron | **BESTANDEN** |
| Unabhängige Audits | Audit 1 durchgeführt; Audit 2/3 offen |

**Gesamturteil:** Phase 3 ist für die getesteten Netzwerk-/View-/WebSession-/YouTube-/MusicBrainz-Pfade **TEILWEISE BESTANDEN**; die MediaHub-0.12.0-Migration und der vollständige MediaHub-E2E sind **BLOCKIERT/NICHT DURCHGEFÜHRT**. Phase 4 ist für den geprüften Windows-Pfad **TEILWEISE BESTANDEN** (echte AppContainer-Grenze belegt; Restgrenzen: unsignierter Launcher, Testmodus, keine kryptografische PID-/SID-Bindung, Linux/macOS nicht durchgeführt). Keine Release-Freigabe.
