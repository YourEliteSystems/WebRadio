# Main-Plugin-Isolation und OS-Sandbox – Phase 4

Stand: 2026-12-07, Freebuff LOCAL. **Keine Produktionsfreigabe.**

## Ausgangsarchitektur

Main-Plugins laufen in einem Electron-Utility-Prozess
(`electron.utilityProcess.fork`), nicht im Electron-Main-Prozess:

- eigener Prozess, eigener Lifecycle, eigener Absturzbereich,
- `contextIsolation`/Renderer-Sandbox gilt für Plugin-Views, nicht für den
  Main-Plugin-Prozess,
- privilegierte Aufrufe laufen über `PluginBroker` und den Parent-Port,
- `PluginWorkerRuntime` lädt Plugin-Code in einem `vm`-Kontext mit
  eingeschränktem `require`,
- `MainPluginHost` setzt `NODE_OPTIONS=--permission` mit ausschließlich
  Leserechten für App-Code und den eigenen Plugin-Ordner,
- `mainPluginBootstrap` entfernt globale Netzwerk-APIs und sperrt
  `process.kill`, `dlopen`, `binding`, `getBuiltinModule` für sensible
  Built-ins (Best-Effort).

**Das ist keine vollständige OS-Sandbox.** Der Utility-Prozess läuft mit dem
normalen Benutzer-Token und kann bei einer Überwindung der vm-/Loader-Grenze
auf Benutzerrechte zugreifen. Das Node-Permission-Modell ist eine
zusätzliche Verteidigungslinie, kein Betriebssystem-Container.

## Windows-Token-Probe (echte Laufzeit)

`scripts/tests/electron-main-sandbox-probe.test.js` startet einen echten
Electron-Utility-Prozess und liest read-only über die Win32-API:

```
AppContainer=0
Integrity=S-1-16-8192   (Medium Integrity)
InJob=0
PrivilegeCount=5
RestrictedSidCount=0
```

Damit ist belegt: **kein AppContainer, Medium Integrity, kein Job Object und
keine Restricted SIDs**. Eine AppContainer-/Low-Integrity-/Restricted-Token-
Sandbox ist damit für den tatsächlich gestarteten Utility-Prozess widerlegt.
Die Probe startet den echten `MainPluginHost` mit `sandboxEnv()`,
`utilityProcess.fork`, Bootstrap und Handshake und liest die Werte des
tatsächlichen Child-Prozesses über Win32-Token-APIs; sie verändert keine
Prozessrechte. Sie ist ein diagnostischer Negativbefund und keine positive
Sandbox-Abnahme. Der frühere Test mit einem nackten `utilityProcess.fork`
bewies nur einen Basisprozess, nicht den Main-Plugin-Prozess; er wurde ersetzt.

Elektron 44.4.1 `ForkOptions` enthält nachweislich keine Option für
AppContainer, Restricted Token, Job-Object-Sicherheitsgrenzen, Integritäts-
level oder Netzwerk-Isolation. Vorhanden sind nur Environment, cwd, stdio,
Session/Partition, macOS-`disclaim` und macOS-`allowLoadingUnsignedLibraries`.
Ein Windows-AppContainer-/Restricted-Token-Start würde einen eigenen nativen
Launcher/Helper mit `CreateAppContainerToken`, `CreateRestrictedToken` und
`STARTUPINFOEX` benötigen. Ein solcher Helper ist **nicht** implementiert und
darf ohne gesonderte Freigabe nicht als native Abhängigkeit hinzugefügt
werden. Ein Job Object allein wäre ebenfalls keine Dateisystem-/Netzwerk-
grenze.

## Funktions- und Rechte-Matrix

| Funktion | Aktueller Weg | Benötigte Capability/Permission | Vermittler |
|---|---|---|---|
| Netzwerk | `context.network.fetch` → Broker → `PluginNetworkClient` | `external-origin` / deklarierte Origin | Broker + DNS/IP-Pinning |
| Dateien (eigene Daten) | `context.storage` | `storage` | PluginStorage über Broker |
| Dateien (App/Plugin-Code) | Nur Lesen über Node-Permission; kein `fs` im vm | keine Plugin-Permission | Host/Loader |
| Einstellungen | `context.settings` | `settings` | Settings-Service über Broker |
| Player | `context.player.*` | `player` | PlayerManager über Broker |
| Mediensteuerung | `context.mediaControls.*` | `media-control` | MediaControls über Broker |
| Events | `context.events.*` | `events` | EventBus, Namespace-gebunden |
| Navigation/UI | `context.navigation`/`context.ui` | `navigation`/`ui` | Registries |
| Externe Links | `context.links.openExternal` | `external-links` | `shell.openExternal` im Main |
| Plugin-Assets | `context.httpOrigin`/Asset-URL | `http-origin`/`local-assets` | PluginHttpServer, Token-URL |
| WebSessions | `context.webSession` → Broker | `web-session` + Origins | PluginWebSessionManager + EgressRegistry |
| YT-Music-Bridge | Kompatibilitätsstub, keine echte Engine | `youtube-api`/`player` | derzeit bewusst deaktiviert |

Die Matrix beschreibt den Ist-Zustand; sie ist keine Behauptung, dass jeder
Weg bereits OS-sandboxed ist.

## Was Main-Plugins nicht erhalten

- keinen direkten `fs`-, `http`-, `https`-, `net`-, `tls`-, `dns`-,
  `child_process`- oder `worker_threads`-Zugriff über den Loader,
- keinen Zugriff auf fremde Plugin-Storage-Bereiche über den Broker,
- keine fremden Proxy-Credentials oder Host-Tokens (der Broker bindet die
  Identität an den Utility-Prozess und das Host-Token),
- keine Änderung der EgressRegistry,
- keine freie Wahl einer externen Origin ohne deklarierte Capability,
- keine globale Netzwerkfreigabe.

## OS-Sandbox-Machbarkeit je Plattform

### Windows 11 (primäre Testumgebung)

- `utilityProcess.fork` in Electron 44.4.1 bietet **keine** Option für
  AppContainer, Restricted Token, Job-Object-Sicherheitsgrenzen oder
  Netzwerk-Isolation. `ForkOptions` enthält nur Umgebung, cwd, stdio,
  Session/Partition und macOS-spezifische Flags.
- AppContainer/Restricted Token erfordern native Win32-Aufrufe
  (`CreateAppContainerToken`, `CreateRestrictedToken`, `STARTUPINFOEX`),
  die ohne eigenes native Addon oder signierten Helper nicht verfügbar sind.
- Job Objects begrenzen Ressourcen (CPU/Speicher/Prozessanzahl), aber nicht
  Dateisystem- oder Netzwerkzugriff.
- Die Token-Probe bestätigt Medium Integrity und `AppContainer=0`; sie ist
  kein Nachweis über Restricted Tokens oder Job-Object-Grenzen.
- **Bewertung: TEILWEISE, nicht OS-sandboxed.** Vorhandene Härtung
  (Utility-Prozess, Node-Permission, vm-Loader, Broker, deaktivierte
  Netzwerk-Globals) bleibt aktiv; eine echte OS-Sandbox ist nicht umgesetzt.
  Der Start erfolgt weiterhin, weil der vorhandene Kompatibilitätsweg nicht
  ohne Freigabe abgeschaltet werden darf. Das ist ein bewusst dokumentierter
  Restrisiko-Start und kein bestandener Isolationsnachweis.

### Linux

- Keine Namespace-/seccomp-/Landlock-Integration im Utility-Prozess.
- Ein `bwrap`-/`systemd-run`-Wrapper wäre plattformabhängig, müsste
  App-Code und Electron-Helper korrekt binden und ist nicht implementiert.
- **Bewertung: NICHT ABGESCHLOSSEN.** Keine Laufzeitprüfung auf Linux in
  dieser Umgebung durchgeführt.

### macOS

- `utilityProcess.fork` bietet `disclaim` (TCC-Zuordnung) und
  `allowLoadingUnsignedLibraries`, aber kein Dateisystem-/Netzwerkprofil.
- `sandbox-exec` ist veraltet und nicht als belastbare, zukunftssichere
  Grenze dokumentiert; ein eigener XPC-/Helper-Dienst mit Seatbelt-Profil
  ist nicht implementiert.
- **Bewertung: NICHT ABGESCHLOSSEN.**

## Angriffstests

Ausgeführt mit echten Electron-Prozessen und isolierten Test-Plugins:

- fremde Plugin-Dateien lesen: `osFsBlocked` (vm-Escape-Versuch) und
  fehlender `fs`-Loader,
- fremde Storage-Bereiche: Broker-Identität + PluginStorage-Trennung,
- private Netzwerkziele/DNS: `PluginNetworkPolicy`/Broker blockieren,
- direkte Netzwerkverbindung: globale APIs deaktiviert, `https`-Builtin
  gesperrt,
- unerlaubte Prozesse: `child_process` gesperrt, `process.kill` gesperrt,
- fremde Prozessdaten/Proxy-Credentials/HMAC: nicht über den Broker
  erreichbar, Host-Token-Bindung,
- EgressRegistry-Manipulation: kein Broker-Methodenzugriff,
- IPC-Identitätsfälschung: `invalid-host-token` wird abgewiesen,
- Requests nach Deaktivierung: Host-Stop beendet den Utility-Prozess,
  verspätete RPCs werden abgewiesen.

Ergebnis: `scripts/tests/electron-plugin-isolation.test.js` bestanden,
`scripts/tests/plugin-security-hardening.test.js` 32/32,
`scripts/tests/plugin-main-host-compat.test.js` bestanden.

Die Windows-Token-Probe `scripts/tests/electron-main-sandbox-probe.test.js`
bestand diagnostisch mit `AppContainer=0`, `Integrity=S-1-16-8192`,
`InJob=0`, `RestrictedSidCount=0` und `PrivilegeCount=5` (8/8 lesbare
Prüfungen, inklusive `AppContainerSid=unknown`). Sie belegt die Abwesenheit der OS-Grenze, nicht ihre Wirksamkeit.
Die Node-Permission-Prüfung im Plugin-Fixture ist ein API-/Modulnachweis und
kein forensischer Syscall-Beweis; das wird nicht als vollständige
Node-Permission-Abnahme ausgegeben.

## Restrisiko

1. Ein entschlossener Angreifer kann theoretisch die vm-/Loader-Grenze
   überwinden. Dann gelten die Rechte des Benutzers; Node-Permission und
   deaktivierte Globals erschweren, ersetzen aber keine OS-Sandbox.
2. Main-Plugins können weiterhin legitime Host-Dienste nutzen; die
   Vertrauensgrenze liegt beim Broker und den Capability-Prüfungen.
3. Ohne native Helper/OS-Container gibt es keine nachweisbare
   Dateisystem- oder Netzwerk-Isolation auf Prozessebene.
4. Die YT-Music-Engine bleibt deaktiviert, bis ein fest verdrahteter,
   OS-isolierter Sidecar existiert.

## Status

**PHASE 4 TEILWEISE.** Die bestehende Härtung ist erhalten und getestet,
eine AppContainer-Sandbox ist mit einer echten Token-Probe widerlegt; eine
vollständige OS-Sandbox ist nicht implementiert. Keine Plattform wird als
vollständig OS-sandboxed bezeichnet.
