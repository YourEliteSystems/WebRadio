# Main-Plugin-Isolation und OS-Sandbox – Phase 4

Stand: 2026-12-08, Freebuff LOCAL. **Keine Produktionsfreigabe.**

## Statusübersicht

| Plattform | Status | Bemerkung |
| --- | --- | --- |
| Windows 11 (x64) | **BESTANDEN (real geprüft)** | AppContainer, Low Integrity, Job Object, stdio-IPC, OS-Grenzen real gemessen |
| Linux | **NICHT DURCHGEFÜHRT** | Keine Implementierung; Main-Plugins werden fail-closed nicht gestartet |
| macOS | **NICHT DURCHGEFÜHRT** | Keine Implementierung; Main-Plugins werden fail-closed nicht gestartet |

Windows 11 ist die primäre Plattform. Auf allen anderen Plattformen gibt es
bewusst **keinen ungeschützten Fallback**: `MainPluginHost.isAvailable()`
liefert dort `false`, der Start schlägt verständlich fehl.

## Architektur (Windows)

```
Electron-Main (Core)
  └─ MainPluginHost
       └─ WinSandboxHost  (stdio-JSON-Transport)
            └─ WebRadioSandboxLauncher.exe   (native C#-Komponente)
                 ├─ AppContainer-Profil "WebRadio.Plugin.<id>"
                 ├─ CreateProcessW mit SECURITY_CAPABILITIES
                 ├─ Low Integrity (S-1-16-4096), keine Capabilities
                 ├─ Job Object (KILL_ON_JOB_CLOSE, ActiveProcessLimit=1)
                 ├─ minimale, sanitisierte Umgebung
                 └─ electron.exe --run-as-node mainPluginBootstrap.js
                      └─ PluginWorkerRuntime (vm, eingeschränktes require)
                           └─ Plugin-Code
```

Der Launcher ist eine kleine, projektspezifische C#-Komponente
(`native/win-sandbox/WebRadioSandboxLauncher.cs`), kompiliert mit dem
in-box `csc.exe`. Er ist **kein allgemeiner Prozess-Launcher**: Exe, Profil,
Pipe-Name, Arbeitsverzeichnis und erlaubte Verzeichnisse werden vom Core
übergeben und validiert; es gibt keine vom Plugin frei wählbaren Argumente.

### Startsequenz (fail-closed)

1. Plugin-Identität und Manifest werden im Core geprüft.
2. `MainPluginHost` wählt auf Windows den nativen Pfad; auf anderen
   Plattformen bricht der Start ab.
3. Der Launcher erstellt bzw. lädt das AppContainer-Profil und leitet die
   Package-SID deterministisch ab.
4. Er prüft die Erreichbarkeit der Runtime (Traverse-X auf der Elternkette,
   RX auf der Runtime und den erlaubten Plugin-/Bootstrap-Verzeichnissen).
5. Er erstellt ein Job Object mit `KILL_ON_JOB_CLOSE` und
   `ActiveProcessLimit=1`.
6. Er startet `electron.exe` mit `ELECTRON_RUN_AS_NODE=1`, einer
   `SECURITY_CAPABILITIES`-Attributliste, einer expliziten Handle-Liste
   (nur stdin/stdout/stderr) und `CREATE_SUSPENDED`.
7. Er prüft den **tatsächlichen** Token: `TokenIsAppContainer=1`,
   Package-SID, Integrity `S-1-16-4096`, Job-Mitgliedschaft.
8. Er gibt die Verifikationszeile `WEBRADIO_SANDBOX_VERIFY {...}` auf
   stdout aus, **bevor** der Thread fortgesetzt wird.
9. `WinSandboxHost` validiert die Zeile; erst danach werden Nachrichten
   gesendet.
10. Der Bootstrap lädt `PluginWorkerRuntime` und das Plugin.
11. Bei jedem Fehler: Prozess beenden, kein Fallback, Fehler an Core und
    Benutzer.

### Umgebung und IPC

Der Sandbox-Prozess erhält **keine** geerbte Elternumgebung. Der Launcher
baut eine minimale Umgebung:

- `SystemRoot`, `windir`, `PATH` (nur Runtime, System32, Windows),
- `TEMP`/`TMP`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA` auf das
  Sandbox-Temp bzw. dessen `Packages\<profil>\AC`-Verzeichnis,
- `WEBRADIO_SANDBOX_*`-Marker,
- ausschließlich explizit übergebene `--env KEY=VALUE`,
- `NODE_OPTIONS` wird auf `--preserve-symlinks-main --preserve-symlinks`
  gesetzt; `NODE_OPTIONS` aus der Elternumgebung wird **nicht** übernommen.

Die IPC läuft über die vom Core geerbten stdio-Handles:
zeilenweise JSON-Objekte. Es gibt **keine Named Pipe** und damit keine
Pipe-DACL, kein Integritätslabel-Problem und keine zusätzliche
Angriffsfläche. Der Launcher reicht stdin/stdout/stderr unverändert weiter
und schreibt seine Diagnose nach stderr (`WEBRADIO_SANDBOX_*`).

### Dateisystemgrenze

- Der AppContainer hat **keinen** Zugriff auf das Benutzerprofil, andere
  Plugin-Ordner, Core-Konfiguration oder Zugangsdaten. Lesbar sind nur die
  für den Host nötigen Dateien: Electron-Runtime, Bootstrap-Verzeichnis und
  der konkrete Plugin-Ordner (inkl. `package.json`); Schreibzugriffe sind auf
  das Sandbox-Temp beschränkt.
- Er hat RX auf der Electron-Runtime, dem Bootstrap-Verzeichnis und dem
  konkreten Plugin-Ordner sowie X (Traverse) auf der Elternkette.
- Das Sandbox-Temp ist beschreibbar; neu erzeugte Dateien erben die
  Package-SID-ACEs (inkl. DELETE) und das Low-Integritätslabel.
- Schreibzugriffe auf das Projekt oder fremde Verzeichnisse werden vom
  Betriebssystem mit `EPERM` abgelehnt.

### Netzwerkgrenze

Der AppContainer wird **ohne** `internetClient`/`privateNetworkClientServer`
erstellt. Ein direkter TCP-Verbindungsversuch aus dem Sandbox-Prozess
scheitert mit `EACCES`. Netzwerkzugriffe der Plugins laufen ausschließlich
über den Core-Broker/Egress-Proxy; der Sandbox-Prozess erhält keine
Proxy-Credentials und keine Egress-Tokens.

## Reale Nachweise (Windows 11, 2026-12-08)

`scripts/tests/electron-main-sandbox-probe.test.js` startet den **echten**
`MainPluginHost` mit dem nativen Launcher und liest den Token des
tatsächlichen Kindprozesses über die Win32-API:

```
AppContainer=1
AppContainerSid=S-1-15-2-… (Package-SID)
Integrity=S-1-16-4096        (Low)
InJob=1
PrivilegeCount=2
RestrictedSidCount=0
```

13/13 Prüfungen bestanden, darunter Launcher-Selbstauskunft **und**
unabhängige OS-Token-Abfrage.

`scripts/tests/fixtures/sandbox-os-probe.js` misst die Grenzen im
AppContainer:

| Prüfung | Ergebnis | Bedeutung |
| --- | --- | --- |
| `externalTcp` | `EACCES` | keine direkte Netzwerkverbindung |
| `projectFile` | `EPERM` | kein Lesen der Projektdateien außer dem explizit für den Host freigegebenen `package.json` |
| `projectWrite` | `EPERM` | kein Schreiben ins Projekt |
| `userProfileFile` | `ENOENT` | kein Zugriff auf das echte Benutzerprofil |
| `sandboxTempWrite` | `writable` | Sandbox-Temp funktioniert |
| `appContainerTempWrite` | `writable` | Electron/Node-Temp funktioniert |
| `home` | Sandbox-Temp | kein echtes Profil |

`scripts/tests/win-sandbox-host.test.js` und
`scripts/tests/win-sandbox-bootstrap.test.js` prüfen den Transport und den
echten Bootstrap (ready → init → started → shutdown) im AppContainer:
**BESTANDEN**.

## Einmaliges Setup (Elevation)

Der AppContainer benötigt Traverse-X auf der Elternkette. Das wird
**einmalig** mit erhöhten Rechten gesetzt:

```
native\win-sandbox\Prepare-SandboxAcl.cmd
```

Das Skript ruft `WebRadioSandboxLauncher.exe --setup-acl WebRadio.PluginHost`
auf. Es setzt ausschließlich nicht vererbbare Traverse-ACEs (`X`), keine
Dateiinhalte, keine rekursiven Rechte. Die Runtime- und Plugin-Ordner werden
bei jedem Start vom Launcher mit RX versehen. Das Setup ist idempotent und
protokolliert nach `native/win-sandbox/acl-setup.log`.

## Kompatibilität und Grenzen

- **Kein `--permission`-Modell mehr im Sandbox-Pfad**: Die OS-Grenze ersetzt
  das Node-Permission-Modell; `PluginWorkerRuntime` bleibt als
  Defense-in-Depth (vm, eingeschränktes `require`, geblockte Built-ins).
- **Keine Restricted SIDs**: Der AppContainer-Token hat 0 Restricted SIDs;
  die Grenze ist die Package-SID/AppContainer-Isolation, nicht ein
  Restricted-Token. Das ist für AppContainer üblich und wird nicht als
  zusätzliche Restricted-Token-Grenze ausgegeben.
- **Einmalige Elevation** für die Elternkette ist erforderlich; ohne sie
  schlägt der Start fail-closed fehl.
- **Keine Code-Signatur** des Launchers; die Integrität muss über das
  Installationspaket/den Build abgesichert werden.
- **Linux/macOS** sind nicht implementiert und werden nicht als unterstützt
  ausgegeben. Ein Start dort ist fail-closed.
- Der Plugin-Code läuft weiterhin in Electron/Node; eine Überwindung von
  Electron-/V8-Lücken ist innerhalb des AppContainers möglich, aber durch
  Low IL, fehlende Netzwerk-Capability und die Dateisystemgrenze begrenzt.
- Der Launcher ist unsigniert und wird nicht aus dem Netz nachgeladen.

## Tests

```
node scripts/tests/win-sandbox-host.test.js        # Transport (SKIP ohne Launcher/Node)
node scripts/tests/win-sandbox-bootstrap.test.js   # Bootstrap + Plugin (SKIP ohne Launcher/Node)
npx electron scripts/tests/electron-main-sandbox-probe.test.js
```

Die Tests überspringen sich auf Nicht-Windows bzw. ohne Test-Runtime
ausdrücklich; ein SKIP ist **kein** Sicherheitsnachweis.
