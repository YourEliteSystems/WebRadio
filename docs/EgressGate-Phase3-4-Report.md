# WebRadio – Restriktive Neuprüfung Egress Gate Phase 3/4

Stand: 2026-12-07, Freebuff LOCAL, Arbeitsstand uncommitted. Keine Produktionsfreigabe.

## 1. Ausgangszustand und Backup-Nachweis

- Repository: `D:\Development\Source\Javascript\Sicherung`
- Branch/HEAD vor der Arbeit: `main` / `9a2a5d3b4ff3496f56c478825a0eefe3ddf73966`
- Der Arbeitsstand war bereits umfangreich geändert: 127 tracked Änderungen, 57 untracked, 1 gelöschte Datei, 184 Statuszeilen.
- Neues vollständiges Backup: `D:\Development\Backups\WebRadio\Egress-Gate-Restrictive-20261207-2250-full`
- Backup-Summary: `LIVE_FILES=542`, `MISSING_FILES=1`, `HASH_ERRORS=0`, `BACKUP_VERIFIED=YES`.
- Das ältere Backup `Egress-Gate-Extended-20261207-213406-full` blieb unverändert.
- Keine Commits, Pushes, Merges, Tags, Releases, Deployments oder Produktivänderungen.

## 2. Phase-3-Ergebnisse

| Teilbereich | Status | Nachweis / Grenze |
|---|---|---|
| `PluginWebSessionManager` / `configureEgress()` | **TEILWEISE BESTANDEN** | 17/17 echter Electron-Test; Identität/Partition/Proxy-Ausfall/Deaktivierung. Der frühere pauschale HTTPS/WSS-Fallback im Normalbetrieb wurde entfernt; 11/11 Node-Policy inkl. Normalbetrieb, Policy-Entzug und DNS-Private-Antwort. Service-Worker- und `webContents === null`-Sonderfälle sind nur für den getesteten Electron-Lauf belegt. |
| MusikBrainz-Core-Service | **BESTANDEN** | 6/6 Service, 3/3 echte Broker-Bridge, 3/3 CSP; feste Artist-Suche, Identität `mediahub`, Queue-/Rate-/Größenlimit. |
| YouTube-Iframe/API | **BESTANDEN** (Testkopie) | Echte `WebContentsView`, `iframe_api`, Embed, Wiedergabe, Audio, Pause/Fortsetzen, Medienwechsel. |
| `youtube-media` / Medien-CDN | **TEILWEISE BESTANDEN** | 15/15 Node-Policy + 11/11 echter Electron-Test; nur XHR/GET/HEAD/POST, `/videoplayback`, `.googlevideo.com`, echter Embed-Frame, DNS/IP und Proxy. Untertitel/Qualität/Vollbild/Live fehlen. |
| Installierter MediaHub 0.12.0 | **TEILWEISE / BLOCKIERT** | Installierte `plugin.json` deklariert `youtube-media` nicht und wurde nicht verändert. Ohne Manifest-Update bleibt die echte Installation eingeschränkt. |
| MediaHub vollständiger Lifecycle/E2E | **NICHT DURCHGEFÜHRT** | Keine vollständige `PluginManager`-/View-/Broker-/Oberflächenkette; nur echte View-/Proxy-/Player-Kopie. |
| OAuth | **TEILWEISE BESTANDEN** | Systembrowser/PKCE/State/Loopback/Code-Flow-Unit und Mock-Tests; kein echter Provider-/Konto-Test ohne Freigabe. |
| YT-Music-Sidecar | **BLOCKIERT** | Keine Implementierung; Anforderungen dokumentiert, keine native Komponente installiert. |

## 3. Phase-4-Ergebnisse

| Plattform | Status | Befund |
|---|---|---|
| Windows 11 | **FEHLGESCHLAGEN / NICHT VORHANDEN** | Echter `MainPluginHost`-Child-Prozess: `AppContainer=0`, `Integrity=S-1-16-8192`, `InJob=0`, `RestrictedSidCount=0`, `PrivilegeCount=5`. Keine AppContainer-, Restricted-Token-, Low-Integrity- oder Job-Object-Sandbox. |
| Linux | **NICHT DURCHGEFÜHRT** | Keine Linux-Laufzeit in dieser Umgebung; Namespaces/seccomp/Landlock/Capability-Drops nicht ausgeführt. |
| macOS | **NICHT DURCHGEFÜHRT** | Keine macOS-Laufzeit; `disclaim`/`allowLoadingUnsignedLibraries` sind kein Sandbox-Nachweis. |
| Defense-in-Depth | **BESTANDEN** (bestehende Grenze) | Utility-Prozess, Node-Permission, vm-Loader, Broker, deaktivierte Netzwerk-Globals; ausdrücklich keine OS-Sandbox. |

Electron 44.4.1 `ForkOptions` bietet keine Option für AppContainer, Restricted Token, Job-Object-Sicherheitsgrenzen, Integritätslevel oder Netzwerkisolation. Ein echter Windows-Sandbox-Start bräuchte einen eigenen nativen Launcher/Helper (`CreateAppContainerToken`, `CreateRestrictedToken`, `STARTUPINFOEX`) und wäre eine neue native Abhängigkeit – nicht ohne gesonderte Freigabe installiert.

## 4. Geänderte Dateien (diese Neuprüfung)

- `electron/core/plugins/CapabilityRegistry.js`
- `electron/plugins/isolation/PluginIsolationPolicy.js`
- `electron/plugins/isolation/PluginNetworkPolicy.js`
- `electron/plugins/isolation/PluginViewHost.js`
- `electron/core/plugins/PluginWebSessionManager.js`
- `electron/plugins/isolation/PluginIsolationManager.js`
- `scripts/tests/phase2-websession-policy.test.js`
- `scripts/tests/plugin-isolation.test.js`
- `scripts/tests/electron-main-sandbox-probe.test.js`
- `package.json`
- `docs/MediaHub-Egress.md`
- `docs/WebSession-Egress.md`
- `docs/Main-Plugin-Isolation.md`
- `docs/PLUGIN_ISOLATION.md`
- `docs/THREAT_MODEL.md`
- `docs/plugin-sdk/02-Manifest.md`
- `docs/plugin-sdk/13-Capabilities.md`
- `Pre_Changelog.md`

## 5. Neue Dateien

- `scripts/tests/youtube-media-policy.test.js`
- `scripts/tests/electron-youtube-media.test.js`
- `docs/YTMusic-Sidecar-Requirements.md`
- `docs/EgressGate-Phase3-4-Report.md`

## 6. Entfernte Dateien

- `scripts/tests/youtube-probe.tmp.js` (temporäre Diagnose, absichtlich entfernt).

`CHANGELOG.md` blieb unverändert.

## 7. Tests nach Testebene

### Unit / Node

- `npm test`: **BESTANDEN**, Exit 0. Enthält u. a. 15/15 `youtube-media-policy`, 11/11 Phase-2-WebSession, 42/42 `plugin-isolation`, 6/6 MusicBrainz, 4/4 YT-Music-Stub, 17/17 Egress Network, 39/39 Egress Lab.
- `node scripts/tests/youtube-media-policy.test.js`: **15/15**.
- `node scripts/tests/phase2-websession-policy.test.js`: **11/11** (inkl. Normalbetrieb, Policy-Entzug und DNS-Private-Antwort).
- `node scripts/tests/plugin-isolation.test.js`: **42/42**.
- `node scripts/tests/musicbrainz-service.test.js`: **6/6**.
- `node scripts/tests/ytmusic-bridge-compat.test.js`: **4/4**.

### Electron-Runtime

- `npx electron scripts/tests/electron-youtube-media.test.js`: **11/11** (echte View, persistente Session, echter Proxy, Wiedergabe/Audio/Pause/Fortsetzen/Medienwechsel, Werbeblockade, kein DIRECT nach Proxy-Stopp).
- `npx electron scripts/tests/electron-websession-egress.test.js`: **17/17**.
- `npx electron scripts/tests/electron-plugin-isolation.test.js`: **BESTANDEN**.
- `npx electron scripts/tests/electron-plugin-manager-transport.test.js`: **BESTANDEN**.
- `npx electron scripts/tests/electron-musicbrainz-bridge.test.js`: **3/3**.
- `npx electron scripts/tests/electron-musicbrainz-csp.test.js`: **3/3**.
- `npx electron scripts/tests/electron-main-sandbox-probe.test.js`: **8/8 lesbar** (echter `MainPluginHost`, diagnostischer Negativbefund, keine positive Sandbox-Abnahme).

### End-to-End

- YouTube-Testkopie: **TEILWEISE BESTANDEN** (echte `WebContentsView` + Proxy + Player, aber nicht die vollständige MediaHub-Plugin-Lifecycle-Kette).
- MediaHub-Oberfläche/Plugin-Manager/Broker/CSP/Deaktivierung/Proxy-Ausfall als eine durchgängige reale Kette: **NICHT DURCHGEFÜHRT**.

### Echte Betriebssystemtests

- Windows-Tokenprobe: ausgeführt; **keine OS-Sandbox**.
- Linux/macOS: **NICHT DURCHGEFÜHRT**.

### Adversariale Tests

Siehe Abschnitt 8/9. Kein Mock-Ergebnis wird als echte OS-Abwehr ausgegeben.

## 8. Bestandene Sicherheitsangriffe

| # | Angriff | Nachweis | Ergebnis |
|---|---|---|---|
| 1 | Private IPv4 | `egress-network` / `PluginNetworkPolicy` | BESTANDEN (Unit) |
| 2 | Private/reservierte IPv6 | `egress-network`, `plugin-isolation` | BESTANDEN (Unit) |
| 3 | DNS-Rebinding | DNS-Tests, Proxy-IP-Pinning | BESTANDEN (Unit/Integration; keine vollständige Race-Prüfung) |
| 4 | CNAME-Kette auf privates Ziel | `egress-network` CNAME/Service-Fail-Tests | BESTANDEN |
| 5 | Redirect auf nicht erlaubtes Ziel | Policy-Redirect-Test, Proxy-Redirect | BESTANDEN (Unit/Integration) |
| 6 | Fremde Plugin-Partition | Egress-Registry-Tests | BESTANDEN |
| 7 | Fremde Plugin-Assets | `pluginHttpServer`, Asset-Tests | BESTANDEN |
| 8 | Identitätsmanipulation über Renderer-Daten | `plugin-isolation`, Identity-Registry | BESTANDEN |
| 9 | Fremde Broker-Methoden | Broker-/IPC-Grenztests | BESTANDEN |
| 10 | Interne Egress-Credentials | Proxy-Auth-/Port-/Rotationstests | BESTANDEN (Funktionsebene, keine Speicherforensik) |
| 11 | HMAC-Tokens für lokale Assets | Egress-Lab-Asset-Tests | BESTANDEN |
| 12 | Core-Dateien | `PluginHttpServer` Traversal/Realpath | BESTANDEN (HTTP-Grenze; keine OS-Dateisandbox) |
| 13 | Andere Plugin-Verzeichnisse | Traversal-/Symlink-/Junction-Tests | BESTANDEN |
| 14 | Direkte Netzwerkverbindung außerhalb des Proxys | `DIRECT`-Ablehnung, deaktivierte Globals, echter YouTube-Proxy-Test | TEILWEISE BESTANDEN (kein Syscall-Trace) |
| 15 | Netzwerk nach Plugin-Deaktivierung | In-Flight-/Dispose-/Registry-Tests | BESTANDEN |
| 16 | Netzwerk nach Berechtigungsentzug | Policy-Replacement-/Identitätstests | BESTANDEN (Policy-Ebene) |
| 17 | WebSocket-Missbrauch | Proxy-/Policy-Tests; View ohne pauschale WS-Freigabe | BESTANDEN (Proxy/Policy) |
| 20 | Redirects/Medien-CDN | `youtube-media`, Redirect-/Proxy-Tests | BESTANDEN für den getesteten Pfad |
| 21 | Prozessstart durch Plugin | Utility-Runtime-/Node-Permission-Tests | BESTANDEN auf API-Ebene; keine OS-Sandbox |
| 23 | Node-Permission-Umgehung | `plugin-security-hardening`, `electron-plugin-isolation` | TEILWEISE BESTANDEN (bekannte Payloads) |
| 24 | VM-Loader-Escape | `electron-plugin-isolation` | TEILWEISE BESTANDEN (bekannte Payloads; kein Vollständigkeitsbeweis) |

## 9. Fehlgeschlagene / nicht ausreichend getestete Angriffe

| # | Angriff | Status | Grund |
|---|---|---|---|
| 18 | Service-Worker-Missbrauch | **TEILWEISE BESTANDEN** | Echter lokaler Service Worker mit Proxy-/Originprüfung im WebSession-Test; kein vollständiger adversarischer Service-Worker-Test im Plugin-View und keine Aussage für jede Electron-Version. |
| 19 | Subresources mit GET-Nebenwirkungen | **NICHT AUSREICHEND NACHGEWIESEN** | Kein dedizierter Test für zustandsändernde GET-Ziele; Policy verbietet POST auf Assets, aber GET bleibt methodisch offen. |
| 22 | Fremde Prozesse/Handles | **NICHT DURCHGEFÜHRT** | Keine OS-Handle-Isolation; Probe prüft nur Tokenwerte. |
| 25 | Main-Plugin ohne OS-Isolation | **FEHLGESCHLAGEN** | Der Prozess startet trotz `AppContainer=0`/Medium Integrity; kein fail-closed OS-Gate. |
| 14 | Direkte Netzwerkverbindung | **TEILWEISE** | Kein vollständiger Syscall-/Firewall-Nachweis; nur API-/Proxy-Ebene. |
| 23/24 | Node-/VM-Escape | **TEILWEISE** | Bekannte Angriffe abgewehrt; keine formale Vollständigkeit. |

## 10. Plattformstatus

- **Windows 11:** Keine OS-Sandbox. Medium Integrity, kein AppContainer, kein Job Object, keine Restricted SIDs. Diagnose aus echtem Child-Prozess. **FEHLGESCHLAGEN** für das Phase-4-Ziel.
- **Linux:** **NICHT DURCHGEFÜHRT**. Keine Namespace-/seccomp-/Landlock-/Capability-Laufzeitprüfung.
- **macOS:** **NICHT DURCHGEFÜHRT**. Keine Seatbelt-/Sandbox-Profil-Prüfung.

## 11. Plugin-Kompatibilität

- Bestehende Main-Plugin-/Broker-/Storage-/Player-/Lifecycle-Tests bleiben bestanden.
- `plugin-main-host-compat`, `plugin-security-hardening`, `plugin-ipc-boundary`, `plugin-isolation-performance` sind Teil von `npm test` und liefen erfolgreich.
- Die Verschärfung von `externalOrigins` im Plugin-View ist eine bewusste Funktionsänderung: direkte externe Bild-/Style-/XHR-Zugriffe sind nicht mehr automatisch erlaubt. Betroffene Plugins müssen Broker oder eine typgebundene Capability nutzen. Das ist keine pauschale Rechteerweiterung.
- Die installierte MediaHub-0.12.0-Konfiguration bleibt unverändert; ohne `youtube-media`-Deklaration ist deren YouTube-Medienpfad eingeschränkt.

## 12. Offene Schwachstellen

1. Keine echte OS-Isolation für Main-Plugins; Windows Medium Integrity, Linux/macOS unbekannt.
2. `webContents === null`-/Service-Worker-Anfragen sind nicht vollständig adversarial abgedeckt.
3. GET-Nebenwirkungen auf fremden Subresources sind nicht dediziert getestet.
4. Der Egress-Proxy schützt DNS/IP und Authentifizierung, ist aber kein Syscall-/Firewall-Isolator.
5. Vollständige MediaHub-Plugin-Lifecycle-E2E fehlt.
6. Installierte MediaHub-Version deklariert `youtube-media` nicht.
7. Untertitel/Qualität/Vollbild/Live und echter OAuth-Provider sind offen.
8. Native Windows-Sandbox-Helper ist nicht implementiert; ohne ihn bleibt Phase 4 unvollständig.
9. Normale `PluginViewHost`-Views nutzen außerhalb des Labors weiterhin den direkten Netzwerkpfad; nur `youtube-media` ist ohne Egress fail-closed. Das ist ein zentraler Architekturblocker, kein behaupteter bestandener Egress-Nachweis.
10. Im WebSession-Pfad ohne Egress wird der Top-Level-Zielhost vor dem Laden aufgelöst und private/reservierte Antworten werden abgelehnt; Subressourcen werden dort weiterhin nur literal geprüft, ohne IP-Pinning. Mit aktivem Egress-Proxy gilt die Proxy-DNS-/IP-Pinning-Grenze. Der Subresource-Restpfad bleibt offen.

## 13. Technische Blocker

- Electron 44.4.1 bietet keine `ForkOptions` für Windows-AppContainer/Restricted Token/Job-Object-Sicherheit.
- Ein nativer Win32-Helper/Launcher ist eine neue native Abhängigkeit und ohne Freigabe nicht installierbar.
- Linux/macOS stehen in dieser Windows-Umgebung nicht als Laufzeit zur Verfügung.
- YT-Music benötigt einen sicheren, core-gestarteten OS-isolierten Sidecar; ohne diesen bleibt die Bridge deaktiviert.
- Die installierte MediaHub-`plugin.json` darf nicht überschrieben werden; ein echtes Capability-Update braucht einen kontrollierten Plugin-Update-/Zustimmungsweg.

## 14. Verbleibende Risiken

- Ein vm-/Loader-Ausbruch kann weiterhin mit Benutzerrechten laufen; Node-Permission und deaktivierte Globals sind Defense-in-Depth, keine OS-Grenze.
- Ein kompromittierter Renderer kann versuchen, erlaubte GET-Endpunkte für Nebenwirkungen zu missbrauchen; die Policy verhindert keine bösartigen erlaubten Ziele.
- DNS-/Redirect-Prüfungen sind zeitpunktbezogen; der Proxy pinnt die geprüfte IP, aber ein vollständiger TOCTOU-Beweis für alle Pfade fehlt.
- Die YouTube-Testkopie beweist Wiedergabe, nicht die volle MediaHub-Oberfläche oder jede Player-Funktion.
- Die Änderung an `externalOrigins` kann bestehende Plugins funktional einschränken; das ist restriktiv beabsichtigt und muss bei Bedarf über eine neue typgebundene Capability gelöst werden.

## 15. Status jeder Teilfunktion

| Teilfunktion | Status |
|---|---|
| WebSession-Identität/Partition | TEILWEISE BESTANDEN |
| WebSession-Policy ohne Egress | BESTANDEN (11/11 Node, echter Electron-Pfad separat) |
| WebSession-Proxy/Fail-Closed | BESTANDEN (17/17) |
| WebSession-Service-Worker/Null-WebContents | TEILWEISE BESTANDEN (echter Lauf, keine vollständige Adversarial-Abdeckung) |
| MusicBrainz-Service | BESTANDEN |
| MediaHub-MusicBrainz-Broker | BESTANDEN |
| YouTube-Iframe/API | BESTANDEN (Testkopie) |
| YouTube-Medien (`youtube-media`) | TEILWEISE BESTANDEN |
| YouTube-Untertitel/Qualität/Vollbild/Live | NICHT DURCHGEFÜHRT |
| MediaHub vollständige E2E | NICHT DURCHGEFÜHRT |
| OAuth (Mock/Unit) | BESTANDEN |
| OAuth (echter Provider) | NICHT DURCHGEFÜHRT |
| YT-Music-Sidecar | BLOCKIERT |
| Windows OS-Isolation | FEHLGESCHLAGEN (echter MainPluginHost, 8/8 Probe) |
| Linux OS-Isolation | NICHT DURCHGEFÜHRT |
| macOS OS-Isolation | NICHT DURCHGEFÜHRT |
| Bestehende Plugin-Kompatibilität | BESTANDEN (Testebene) |
| Adversariale Node-/VM-Abwehr | TEILWEISE BESTANDEN |

## 16. Gesamteinschätzung und nächste Schritte

Phase 3 ist **TEILWEISE BESTANDEN**: Die zentrale Egress-Grenze, MusicBrainz und die typgebundene YouTube-Medienfreigabe sind mit echten Electron-/Proxy-Tests belegt. Der normale WebSession-Pfad hat keine pauschale HTTPS/WSS-Freigabe mehr. Die vollständige MediaHub-Oberfläche, Untertitel/Qualität/Vollbild/Live, ein echter OAuth-Provider und die installierte `youtube-media`-Deklaration fehlen.

Phase 4 ist **NICHT ABGESCHLOSSEN**: Für Windows ist die fehlende OS-Isolation jetzt durch einen echten `MainPluginHost`-Child-Prozess-Negativbefund belegt; Linux und macOS wurden nicht ausgeführt. Ein Job Object allein oder eine vm ist keine OS-Sandbox.

Nächste notwendige Schritte:

1. Native Windows-Sandbox-Architektur (AppContainer/Restricted Token) nur mit gesonderter Freigabe und positivem Runtime-Nachweis.
2. Linux-/macOS-Tests auf echten Zielsystemen, inklusive Namespaces/seccomp/Landlock bzw. Seatbelt.
3. MediaHub-Plugin-Update mit sichtbarer `youtube-media`-Deklaration und vollständige Lifecycle-E2E.
4. Service-Worker-/Null-WebContents-/GET-Nebenwirkungs-Angriffe ergänzen.
5. Echte OAuth-Provider-Prüfung nur mit isoliertem Testkonto und Freigabe.
6. YT-Music-Sidecar erst nach nachgewiesener OS-Isolation und ohne native Abhängigkeit ohne Freigabe.

## Anhang: Nachtrag Audit-Fixes (2026-12-07)

Der unabhängige Audit fand drei korrigierbare, sicherheitsrelevante Punkte:

1. Der normale WebSession-Pfad ohne Egress erlaubte pauschal HTTPS/WSS. Das ist behoben: `_configureSession` nutzt jetzt immer die exakten, typgebundenen Policy-Mengen; ohne aufgelöste Policy bleibt nur die Manifest-Origin-Menge. Negativtest für `https://evil.example` als XHR/Script sowie Policy-Entzug sowie DNS-Private-Antwort ergänzt (11/11).
2. Der Asset-Preflight verlangte den Fixture-Marker `__egressLabAssetState` und hätte die echte MediaHub-View bei aktivem Egress blockiert. Er prüft jetzt generisch ein nicht-leeres JavaScript-Asset über dieselbe Session/Proxy-Kette.
3. Die Phase-4-Probe startete nur einen nackten Utility-Prozess. Sie startet jetzt den echten `MainPluginHost` inklusive `sandboxEnv`, Bootstrap und Handshake; 8/8 lesbar, Werte unverändert `AppContainer=0`, `Integrity=S-1-16-8192`, `InJob=0`, `RestrictedSidCount=0`, `PrivilegeCount=5`.

Nach dem zweiten Audit zusätzlich behoben: Policy-Entzug beendet die WebSession auch ohne Egress (`POLICY_CHANGED`); `will-frame-navigate` nutzt immer die typgebundene `subFrame`-Menge statt eines separaten URL-Validators; `data:`/`blob:` sind nur noch für Bild/Medien/Font/Style/Other zulässig, nicht für Script/Frame/XHR; URL-Credentials werden abgelehnt; und eine echte `PluginViewHost`-View mit `youtube-media` ohne Egress wird nachweislich nicht geladen (neuer Electron-Test).

Zusätzlich: Der YouTube-Test wertet eine fehlende installierte `player.html` nicht mehr als Exit 0, sondern als **NICHT DURCHGEFÜHRT** (Exit 2); der Sandbox-Test verhält sich auf Nicht-Windows genauso. Eine View mit `youtube-media` wird ohne aktives Egress-Profil fail-closed nicht geladen; es gibt keinen direkten Medien-Fallback. Der Node-Permission-Nachweis im Plugin-Fixture bleibt ein API-/Modulnachweis, kein Syscall-Beweis.

Verbleibend: Die drei YouTube-Origin-Tabellen sind noch nicht in eine gemeinsame Definition konsolidiert; das ist ein Wartungsrisiko, kein aktueller Bypass. Service-Worker-/Null-WebContents-Fälle und die vollständige MediaHub-E2E bleiben offen.
