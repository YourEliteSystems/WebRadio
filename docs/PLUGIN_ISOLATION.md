# Plugin-Isolation (Beta.2)

**Status:** implementiert und lokal getestet. Dieses Dokument beschreibt die
tatsächlichen Grenzen – nicht eine behauptete vollständige Sandbox.

## Ziel

Renderer-Plugins teilen sich nicht mehr den privilegierten WebRadio-Renderer.
Main-Plugins werden nicht mehr mit `require(mainFile)` im Electron-Main-Prozess
ausgeführt. Jeder privilegierte Aufruf läuft über einen zentralen Broker, der
die Identität aus dem tatsächlichen Ausführungskontext ableitet.

## Renderer-Plugins

Jedes Renderer-Plugin erhält ein eigenes `WebContentsView`:

- eigener Renderer-Prozess und eigene `persist:webradio-plugin-<hash>`-Session,
- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `webviewTag: false`,
- eigenes minimales Preload (`pluginViewPreload.js`),
- eigene Custom-Protocol-Origin `webradio-plugin://p-<name>-<hash>`,
- plugin-spezifische CSP,
- eigene WebContents-ID als serverseitige Identität.

Der Core-Renderer importiert kein Plugin-Skript mehr. `renderer/ui/PluginView.jsx`
ist nur noch ein Positionsgeber: Es meldet den sichtbaren Content-Bereich an den
Main-Prozess und aktiviert die native View. Die View wird als Kind des
`BrowserWindow.contentView` über dem Content-Bereich positioniert.

### Identität

`PluginIdentityRegistry` bindet eine View ausschließlich über die von Electron
vergebene WebContents-ID. Eine vom Plugin übermittelte `pluginId` wird weder
gelesen noch als Identität akzeptiert. Beim Zerstören der View wird die Bindung
gelöst; ein unbekannter oder geschlossener WebContents erhält `UNKNOWN_SENDER`.

### Lifecycle

Deaktivieren, Entfernen und Rescan zerstören die View, lösen die Identität,
entfernen Broker-Abonnements und Provider und schließen die Session. Ein
Renderer-Absturz wird protokolliert, räumt die Broker-Ressourcen des Plugins
auf; die View wird nach einem begrenzten Backoff neu erzeugt, sofern das
Plugin weiterhin aktiviert ist. Ein endgültig entferntes Plugin löscht
zusätzlich die persistente Partition (Cookies/Cache).

## Main-Plugins

Main-Plugins laufen in `utilityProcess.fork`:

- eigenes Prozess-Objekt, kein Zugriff auf `BrowserWindow`, `ipcMain`, `app` oder
  andere Main-Prozess-Objekte,
- eingeschränkter CommonJS-Loader über `vm` mit Allowlist (`path`, `url`,
  `crypto`, `events`, `util`, `buffer`, `assert`, `string_decoder`) und
  plugin-lokalem `node_modules`,
- blockierte Module: `fs`, `child_process`, `net`, `http`, `https`, `dns`,
  `tls`, `worker_threads`, `electron`, `vm`, `module`, `process` u. a.,
- RPC über `process.parentPort`; jede Anfrage wird über das beim Fork erzeugte
  Host-Token einer Plugin-ID zugeordnet,
- zusätzlich Node-Permission-Modell (`NODE_OPTIONS=--permission`): lesend nur
  Electron-Code und Plugin-Ordner, keine Schreibzugriffe, kein
  `child_process`, keine nativen Addons,
- Start-, Stop-, Restart- und Crash-Behandlung; ein Plugin-Absturz beendet die
  Anwendung nicht.

**Wichtig:** Ein Utility-Prozess ist keine Betriebssystem-Sandbox. Das
Node-Permission-Modell reduziert die Rechte auf Lesen im Electron-Code und im
Plugin-Ordner; Schreibzugriffe, `child_process`, native Addons und Worker sind
gesperrt. Der `vm`-Loader ist dennoch keine undurchdringbare Sicherheitsgrenze:
Ein entschlossener Angreifer kann grundsätzlich über Host-Objekte (`Buffer`,
`process`, RPC-Funktionen) aus dem vm-Kontext ausbrechen. Der Bootstrap härtet
die konkret erreichbaren Vektoren (`process.kill`/`dlopen`/`binding`,
`getBuiltinModule` für Netzwerk-/Prozessmodule, globale `fetch`/`WebSocket`),
Unter Windows blockiert der native AppContainer Netzwerk physisch (keine
Netzwerk-Capability, Low Integrity, Job Object); Linux/macOS haben keine
implementierte OS-Sandbox und brechen fail-closed ab. Ein vm-/Chromium-
Ausbruch innerhalb des AppContainers bleibt ein Restrisiko; die Main-Plugin-
Isolation wird für die nicht implementierten Plattformen ausdrücklich als
**nicht durchgeführt** bezeichnet.

## Broker

`PluginBroker` ist die einzige privilegierte Schnittstelle. Jeder Aufruf:

1. ermittelt die Identität aus WebContents-ID bzw. Main-Host-Token,
2. prüft den Aktivierungsstatus,
3. prüft Permission und Capability der aufgelösten Policy,
4. führt die Operation mit der authentifizierten Plugin-ID aus,
5. protokolliert Allow/Deny mit gekürzter Methode und Grund,
6. rate-limitiert Netzwerk- und sonstige Aufrufe.

Die Methoden sind eng zugeschnitten: `storage.*`, `settings.*`, `navigation.*`,
`ui.*`, `player.*`, `mediaControls.*`, `webSession.*`, `assets.*`, `events.*`,
`history.*`, `localization.*`, `network.fetch`, `links.openExternal`,
`log.write` und `view.ready`.
Es gibt keine universelle `eval`-/`require`-/`ipc`-Brücke. Renderer-Plugins
bekommen `context.network.fetch` und `context.links.openExternal`; direkte
externe `fetch()`-Aufrufe sind durch die View-CSP (`connect-src` nur eigene
Assets) gesperrt.

### Kommunikationswege (Beta.2-Fix)

Die folgenden Wege sind die einzigen Wege für privilegierte Plugin-Kommunikation:

1. **Renderer-Plugin → Broker:** `pluginViewPreload.js` ruft ausschließlich
   `ipcRenderer.invoke("plugin:rpc", …)` auf. `pluginHostHandlers` bildet die
   Identität aus `event.sender.id` und ruft
   `PluginBroker.handleFromWebContents`. Vom Renderer übermittelte
   `pluginId`-Felder werden ignoriert.
2. **Main-Plugin → Broker:** Der Utility-Prozess spricht über
   `process.parentPort`; `MainPluginHost` ordnet die Nachricht über das beim
   Fork erzeugte Host-Token zu und ruft
   `PluginBroker.handleFromMainHost` auf. Ein fehlendes/falsches Token ergibt
   keine Identität.
3. **Broker → Renderer:** Der Broker hält die Event-, Player-, Media- und
   WebSession-Abonnements und sendet über den an die WebContents-ID gebundenen
   Transport von `PluginViewHost`. Der Renderer erhält sie über `plugin:event`.
4. **Broker → Main-Plugin:** Der Broker sendet über den an das Host-Token
   gebundenen Transport von `MainPluginHost` an den Utility-Prozess. Dazu
   gehören Event-/Player-/Media-Pushes und die internen Hook-Subscriptions;
   der `MainPluginHost` hält keinen eigenen EventBus-Listener mehr.
5. **Zwischen Plugins:** Es gibt keinen direkten Kanal. Core- und
   Plugin-Events laufen über den EventBus, den nur der Broker für Plugins
   abonniert; `events.emit` ist auf den eigenen Namensraum
   `plugin.<pluginId>.*` beschränkt. Fremde Storage-, Settings-, Provider-,
   Asset- und WebSession-Namespaces sind nicht erreichbar.

### Eindeutigkeit und Lifecycle

- **Idempotente Abonnements:** `events.subscribe`, `player.subscribe`,
  `mediaControls.subscribe` und die drei `webSession.*`-Abonnements prüfen
  ihren Kontext. Wiederholte Aufrufe aus demselben Kontext erzeugen keinen
  zweiten EventBus-/Player-Listener.
- **Kontext statt Plugin-ID:** Main-Host und Renderer-View desselben Plugins
  sind getrennte Ausführungskontexte. `disposeContext` entfernt nur die
  Ressourcen des betroffenen Kontexts; ein Main-Stop räumt keine laufende View
  mit ab.
- **Rebind/Policy-Ersetzung:** Ein neuer Renderer-Rebind, ein neuer
  Host-Token und eine neue Policy entfernen zuerst alle alten Abonnements,
  Provider und Transporte. Verspätete Event-Handler einer ersetzten Identität
  senden nicht mehr an den neuen Kontext.
- **In-Flight:** Nach einem asynchronen Handler prüft der Broker erneut, ob
  die Identität noch aktuell ist. Wurde das Plugin inzwischen deaktiviert,
  neu gebunden oder mit einer neuen Policy versehen, endet der Aufruf mit
  `PLUGIN_INACTIVE` statt mit einem späten Erfolg.
- **Push-Envelope:** Alle Broker-Pushes an den Utility-Prozess verwenden
  `{ type, payload }`. Ein Event ist `{ type: "event", payload: { event,
  payload } }`; ein Hook ist `{ type: "hook", payload: { event, data } }`.
  Es gibt keine typabhängigen Sonderformen wie `{ type, state }` oder
  `{ type, event, data }` mehr. Der Bootstrap akzeptiert die alten Formen nur
  als Kompatibilitätsfallback für einen älteren Host.

**Hooks:** Deklarierte Legacy-Hooks (`onMetadata`, `onPlay`, …) werden vom
`MainPluginHost` über die interne, Host-Token-authentifizierte Methode
`PluginBroker.subscribeMainHooks` abonniert. Der Broker prüft dafür das
Host-Token, beschränkt die Subscription auf die vom Host deklarierten,
bekannten Lifecycle-Events, hält die EventBus-Listener, sendet mit
`type: "hook"` über den gebundenen Main-Transport und räumt sie bei
Policy-Ersetzung, Host-Rebind und Deaktivierung zusammen mit den übrigen
Abonnements auf. Eine `events`-Permission ist für diesen separaten,
host-authentifizierten Lifecycle-Kanal nicht erforderlich; er ist keine
beliebige `events.subscribe`-Route und erhält bestehende Main-Plugins. Sie
sind Lifecycle-Callbacks, keine frei aufrufbaren RPC-Methoden; ihre Payloads
sind dieselben Core-Events und sie können keine Broker-Operation auslösen.
Der Host-Token ist die Identitätsgrenze dieses internen Pfads.

**Init-Snapshot:** Auch den initialen Kontext liest der `MainPluginHost` über
`PluginBroker.getMainContextSnapshot(pluginId, hostToken)`. Storage und
Settings werden nur mit der jeweiligen Permission und ausschließlich für die
eigene Plugin-ID geliefert; der rohe Player-State ist an `player` gebunden,
`media-control` mit Capability `media-controls` erhält nur die URL-freie
Projektion. Falsches Token oder eine nicht mehr aktuelle Identität liefert
`null`, keine Teilwerte.

### Identität und Consent

Die Policy wird aus dem bereits vom Loader aufgelösten Manifest erzeugt.
Wildcards und vom Benutzer zurückgehaltene Rechte sind zu diesem Zeitpunkt
bereits expandiert bzw. entfernt. Eine geänderte Policy ersetzt die
Broker-Identität; die alte WebContents-Bindung wird ungültig. Fremde
Plugin-Namensräume in Einstellungen, Storage, Assets, Providern und
WebSessions sind nicht erreichbar.

## Netzwerk

Zwei Durchsetzungspunkte:

1. **Broker-Client** (`PluginNetworkClient`): Origin-Allowlist aus
   `externalOrigins` und Capability-Origins, Prüfung jedes Redirect-Ziels,
   DNS-Auflösung, Ablehnung privater/reservierter Adressen und Pinning der
   geprüften IP für den tatsächlichen Socket.
2. **Plugin-Session** (`webRequest.onBeforeRequest`): prüft jede tatsächliche
   Anfrage der View, inklusive direkter `fetch()`-Aufrufe und Redirects. Der
   plugin-eigene Token-Server ist die einzige Loopback-Ausnahme. Im aktuellen
   Code verlangt `PluginViewHost` vor dem Laden einer View ein aktives
   Egress-Profil (`egressRegistry.isEnabled()`); fehlt es, zeigt die View eine
   Fehlerseite (fail-closed).
3. **WebSessions** (`PluginWebSessionManager`): prüfen sowohl im Egress-Lab-Pfad
   als auch im Normalbetrieb strikte typgebundene Origin-Mengen
   (`webSessionOrigins` plus `webSessionImageOrigins`, `webSessionMediaOrigins`,
   `webSessionIframeOrigins`, `webSessionOauthOrigins`,
   `webSessionWebsocketOrigins`). OAuth-Origins bleiben auf Top-Level-Navigationen
   beschränkt. Ohne aktiven Egress-Proxy prüft nur die Top-Level-Navigation DNS
   gegen private/reservierte Adressen; Subressourcen in WebSessions besitzen im
   Normalbetrieb kein vollständiges IP-Pinning (siehe
   [`WebSession-Egress.md`](WebSession-Egress.md)).

YouTube-Origins werden nur bei den Capabilities `youtube-iframe`/`youtube-api`
und nur typgebunden freigegeben. Es gibt keine globale Iframe-Freigabe.
WebSession-Origins sind separat und werden nicht automatisch zu API-Origins.
Dynamische `googlevideo.com`-Medien benötigen zusätzlich die ausdrücklich
deklarierte Capability `youtube-media`; sie ist weder in `youtube-iframe`
enthalten noch eine allgemeine CDN-Freigabe (nur XHR, `/videoplayback`,
`.googlevideo.com`, echter YouTube-Embed-Frame).

## Assets, Sessions und Player

- Der bestehende Token-HTTP-Server bleibt die Asset-Grenze. Zusätzlich ist jede
  View-Origin serverseitig genau einer Plugin-ID zugeordnet; eine fremde
  View-Origin erhält für einen fremden Token `403`.
- WebSessions bleiben plugin-spezifisch partitioniert; der Broker übergibt die
  authentifizierte Plugin-ID und die deklarierten HTTPS-Origins.
- Player-Provider werden über den Broker registriert. `PlayerManager` prüft die
  Owner-ID bei Registrierung, Aktivierung, Update und Entfernung. Deaktivierte
  Plugins verlieren ihre Provider und Abonnements.

## Restrisiken

- **Windows: echte AppContainer-Sandbox, Linux/macOS offen.** Unter Windows
  startet `MainPluginHost` über den nativen Launcher im AppContainer mit Low
  Integrity (`S-1-16-4096`), Job Object und ohne Netzwerk-Capability; die
  OS-Token-Probe (`scripts/tests/electron-main-sandbox-probe.test.js`) bestätigt
  `AppContainer=1`, Package-SID, `InJob=1` und keine Netzwerk-Capability
  (siehe [`Main-Plugin-Isolation.md`](Main-Plugin-Isolation.md)). Auf Linux und
  macOS existiert keine implementierte OS-Sandbox; der Start bricht dort
  fail-closed ab. Ein vm-Ausbruch innerhalb des AppContainers bleibt ein
  Restrisiko, ist aber nicht mehr gleichbedeutend mit vollen Benutzerrechten.
- **Renderer-Sandbox ist Electron-/Chromium-Sandbox:** Sie schützt gegen
  Node-Zugriff und fremde WebContents, aber nicht gegen einen Chromium-0-day.
- **Same-User-Dateizugriff:** Innerhalb der freigegebenen Pfade (Electron-Code,
  eigener Plugin-Ordner) kann ein ausgebrochenes Main-Plugin lesen. Außerhalb
  dieser Pfade blockiert Node `ERR_ACCESS_DENIED`; Netzwerk bleibt erreichbar.
- **Netzwerk ist logisch, nicht physisch getrennt:** Die Policy verhindert
  fremde Origins und private Ziele im Broker und in der Plugin-Session. Ein
  kompromittierter Main-Prozess kann trotz `process`-Härtung theoretisch an
  ihr vorbei operieren; Renderer-APIs sind dagegen auf `context.network.fetch`
  beschränkt.
- **Broker und Main-Host teilen den vertrauenswürdigen Main-Prozess:** Die
  zentralen Prüfungen sind technisch im Main-Prozess durchgesetzt, aber ein
  bereits kompromittierter Main-Prozess kann den Broker umgehen. Das ist eine
  Architekturgrenze, keine Sandbox gegen den Main-Prozess.
- **Interne Hook-Subscription:** Sie läuft über den Broker, ist aber keine
  frei aufrufbare RPC-Methode und unterliegt deshalb nicht den normalen
  RPC-Rate-Limits. Der Host weist sich mit dem Fork-Token aus; die Listener
  werden mit dem Main-Kontext abgeräumt.
- **Keine sichtbare GUI-/YouTube-/OAuth-Prüfung auf diesem Host:** Die
  automatisierten Electron-Tests prüfen Views, Broker, Assets, Provider und den
  Utility-Prozess; ein realer YouTube-/OAuth-Durchlauf mit sichtbarem Fenster
  wurde nicht durchgeführt.

## Tests

- `scripts/tests/plugin-isolation.test.js` – Broker-/Identitäts-Angriffstests,
  inklusive doppelter Abonnements, Rebind/Policy-Ersetzung, In-Flight-Abbruch,
  ungültiger Payloads und erlaubter externer API-/Medienzugriffe.
- `scripts/tests/plugin-main-host-compat.test.js` – echter `MainPluginHost` mit
  echtem Broker: kein direkter Player-Broadcast, einheitlicher Push-Envelope.
- `scripts/tests/plugin-ipc-boundary.test.js` – echte `pluginHostHandlers` und
  echter Broker: Senderidentität, unbekannte Sender, View-Steuerung,
  Provider-Resultate und zwei getrennte Plugins.
- `scripts/tests/plugin-isolation-performance.test.js` – Policy-/Origin-Latenz.
- `scripts/tests/electron-plugin-isolation.test.js` – echter Electron-Lauf mit
  zwei WebContentsViews, getrennten Partitionen, Sandbox-Preferences,
  HTTP-Asset-Origin-Bindung, Provider-Ownership, Utility-Prozess,
  Node-Permission-/Prozess-Härtung und Rapid-disable/enable-Race-Test.
- **Renderer-CSP-/Session- und WebSession-Subressourcen-Grenzen:**
  Ohne aktivierten Egress-Proxy bleibt bei WebSession-Subressourcen ein
  DNS-Rebinding-Restpfad ohne IP-Pinning bestehen; sichtbare GUI-, YouTube-,
  OAuth- und Radio-Läufe auf diesem Host wurden nicht durchgeführt. Siehe auch
  `scripts/tests/phase2-websession-policy.test.js`,
  `scripts/tests/electron-websession-egress.test.js` und
  `scripts/tests/electron-main-sandbox-probe.test.js`.

---

## Phase 4 – native Windows-Sandbox (2026-12-08)

Main-Plugins werden unter Windows 11 nicht mehr über
`utilityProcess.fork`, sondern über den nativen Launcher
`native/win-sandbox/WebRadioSandboxLauncher.exe` gestartet:

- echtes AppContainer-Profil (`WebRadio.Plugin.<id>`),
- Low Integrity (`S-1-16-4096`),
- Job Object (`KILL_ON_JOB_CLOSE`, `ActiveProcessLimit=1`),
- minimale, sanitisierte Umgebung ohne geerbte `NODE_OPTIONS`/Proxy-Tokens,
- stdio-JSON-IPC über geerbte Handles (keine Named Pipe),
- Verifikation des tatsächlichen Tokens vor dem Resume,
- fail-closed, wenn Launcher, Profil oder Verifikation fehlen.

Die vollständige Architektur, die realen Messwerte und die Grenzen stehen in
`docs/Main-Plugin-Isolation.md`. Windows ist **BESTANDEN**; Linux und macOS
sind **NICHT DURCHGEFÜHRT** und werden fail-closed nicht gestartet.

Die alte Utility-Process-Beschreibung in diesem Dokument bleibt als
historischer Stand erhalten; sie beschreibt **nicht** mehr den
Produktionspfad unter Windows.
