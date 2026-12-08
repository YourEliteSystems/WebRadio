# Bedrohungsmodell für WebRadio

**Status:** technische Bestandsaufnahme nach der Plugin-Isolation in Beta.2.
Kein formelles Sicherheitsaudit. Dieses Dokument unterscheidet ausdrücklich
zwischen implementierten Grenzen, automatisierten Tests und verbleibenden
Risiken.

## Umfang und Schutzgüter

WebRadio ist eine Electron-Desktopanwendung mit privilegiertem Main-Prozess,
zwei Core-Fenstern, Plugin-Views, Plugin-Utility-Prozessen, einem lokalen
Token-HTTP-Server, Netzwerkzugriff für Radio/YouTube/APIs und einem
Aktualisierungssystem.

Zu schützende Werte:

- lokale Einstellungen, Favoriten, Verlauf, Protokolle und Diagnoseinformationen;
- gespeicherte Zugangsdaten und OAuth-Tokens;
- Integrität von Anwendung, Plugins und Updates;
- Verfügbarkeit und Stabilität von Audio, UI und Plugin-Prozessen;
- Kontrolle über Dateisystem, Betriebssystemprozesse und externe Verbindungen;
- Trennung der Daten, Einstellungen, Assets, Provider und Sessions
  verschiedener Plugins.

## Vertrauensgrenzen im aktuellen Stand

### Core-Fenster

Haupt- und Einstellungsfenster setzen `contextIsolation: true` und
`nodeIntegration: false`; beide setzen weiterhin `sandbox: false`, weil ihre
Preload-Skripte Node-Funktionen benötigen. Die Core-Renderer führen keinen
Plugin-Code mehr aus. Plugin-Code läuft ausschließlich in separaten
`WebContentsView`s.

### Renderer-Plugins

Jedes Renderer-Plugin hat ein eigenes `WebContentsView` mit:

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`;
- eigener `persist:`-Session-Partition;
- minimalem Preload ohne Node-API;
- eigener Custom-Protocol-Origin `webradio-plugin://…` und eigener CSP;
- serverseitiger Identität über die tatsächliche WebContents-ID.

Ein Plugin kann damit nicht in den JavaScript-Kontext, das DOM, die
Preload-API, den Storage, die Einstellungen, die Assets, die Provider, die
Navigation oder die WebSessions eines anderen Plugins greifen. Der Broker
verwirft jede vom Plugin übermittelte fremde Plugin-ID als Identitätsquelle.

### Main-Plugins

Main-Plugins laufen in einem Electron-`utilityProcess` mit eingeschränktem
CommonJS-Loader. Sie erhalten keine Main-Prozess-Objekte. `fs`,
`child_process`, `net`, `http`, `https`, `dns`, `electron` und weitere
privilegierte Module sind blockiert. Zusätzlich läuft der Prozess unter dem
Node-Permission-Modell: Lesen ist nur im Electron-Code und im Plugin-Ordner
erlaubt; Schreibzugriffe, `child_process`, native Addons und Worker sind
gesperrt. Privilegierte Operationen laufen als RPC über den Broker; das
Host-Token wird beim Fork erzeugt und ist nur dem jeweiligen Prozess bekannt.

**Wichtig:** Der Utility-Prozess ist keine Betriebssystem-Sandbox. Er läuft mit
den Rechten des Benutzers. Der `vm`-Loader kann durch entschlossene Angreifer
über Host-Objekte (`Buffer`, `process`, RPC-Funktionen) potenziell umgangen
werden. Das Permission-Modell begrenzt dann Dateisystem-/Prozesszugriffe,
aber Netzwerk und die freigegebenen Lesepfade bleiben erreichbar. Dieses
Restrisiko wird nicht als vollständige Isolation bezeichnet.

### Broker

Der Broker ist die einzige privilegierte Schnittstelle. Er prüft für jeden
Aufruf Identität, Aktivierungsstatus, Permission, Capability und ggf.
Nutzerzustimmung (die Zustimmung ist bereits in die aufgelöste Policy
eingeflossen). Er protokolliert Allow/Deny und begrenzt Netzwerkaufrufe.
Methoden sind eng zugeschnitten; es gibt keine universelle `eval`-, `require`-
oder `ipc`-Brücke.

### Kommunikationswege und Eindeutigkeit

Renderer-Plugins erreichen den Broker ausschließlich über `plugin:rpc`; die
Identität stammt aus `event.sender.id`. Main-Plugins erreichen ihn
ausschließlich über `process.parentPort` und werden anhand ihres Host-Tokens
zugeordnet. Broker-Pushes an Renderer und Utility-Prozess laufen über die an
diese Identitäten gebundenen Transporte. Zwischen zwei Plugins existiert kein
direkter Kanal; EventBus-Zustellung wird ausschließlich über
Broker-Abonnements vermittelt, und `events.emit` ist auf den eigenen
Namensraum beschränkt.

Abonnements sind pro Ausführungskontext idempotent. Ein Renderer-Rebind, ein
neuer Main-Host-Token oder eine neue Policy räumt die alten Abonnements,
Provider und Transporte auf. Nach einem asynchronen Handler prüft der Broker
die Identität erneut und beendet den Aufruf bei zwischenzeitlicher
Deaktivierung mit `PLUGIN_INACTIVE`. Alle Broker-Pushes verwenden den
Envelope `{ type, payload }`.

Deklarierte Legacy-Hooks (`onPlay`, `onMetadata`, …) werden über die interne,
Host-Token-authentifizierte Methode `PluginBroker.subscribeMainHooks`
abonniert. Der Host beschränkt sie auf die bekannten Lifecycle-Events; eine
`events`-Permission ist für diesen separaten Kanal nicht erforderlich. Der
Broker hält die EventBus-Listener und räumt sie mit dem Main-Kontext ab. Sie
sind Lifecycle-Callbacks, keine frei aufrufbaren RPC-Methoden, und können
keine Broker-Operation auslösen.

Der initiale Kontext (Storage, Settings, Player-/Media-Snapshot) kommt über
`PluginBroker.getMainContextSnapshot`; die Werte sind an Host-Token,
aktuelle Identität und die jeweilige Permission gebunden. Der Main-Host
liest diese Daten nicht mehr direkt an der zentralen Grenze vorbei.

### Lokaler Plugin-HTTP-Server

Der Server bindet ausschließlich an `127.0.0.1` auf einem dynamischen Port.
Ressourcen liegen unter einem serverseitig erzeugten, unratbaren Token-Pfad.
Zusätzlich ist jede Plugin-View-Origin genau einer Plugin-ID zugeordnet:
Eine fremde View-Origin erhält für einen fremden Token `403`. Deaktivieren,
Entfernen, Update und Rescan rotieren den Token und melden die Registrierung
sofort ab.

Der Token schützt gegen enumerierbare Plugin-IDs und fremde Views, nicht gegen
einen bereits kompromittierten lokalen Prozess, der den Token kennt. CORS ist
keine Authentifizierung.

### Netzwerk

Der Broker-Client (`PluginNetworkClient`) prüft jede URL und jedes Redirect-Ziel gegen die
Plugin-Policy, löst DNS auf, lehnt private/reservierte Adressen ab und pinnt die
geprüfte IP. Die Plugin-Session (`PluginViewHost`) prüft jede tatsächliche Anfrage über
`webRequest.onBeforeRequest`, auch direkte `fetch()`-Aufrufe aus der View, und lädt die
View nur bei aktivem Egress-Profil (fail-closed).
YouTube-Origins werden nur mit `youtube-iframe`/`youtube-api` freigegeben.
Dynamische `googlevideo.com`-Ziele sind nur mit der separaten Capability
`youtube-media` und ausschließlich für XHR auf `/videoplayback` aus dem echten
YouTube-Embed-Frame (`/embed/...`) erreichbar; Redirect-Neubewertung
bleibt aktiv (IP-Pinning im Egress-Proxy bzw. im Broker-Client).
WebSession-Origins sind separat und keine allgemeinen
API-Origins; OAuth-Origins sind ausschließlich Top-Level-Navigationen.
WebSessions prüfen auch im Normalbetrieb ohne Egress-Proxy alle Anfragen
typgebunden gegen ihre deklarierten Origin-Listen; nur Top-Level-Navigationen
lösen dort DNS vor dem Laden gegen private/reservierte Adressen auf, während
Subressourcen im Normalbetrieb kein eigenes IP-Pinning besitzen.

### Content Security Policy

Jede Plugin-View erhält eine eigene CSP. Skripte kommen nur von der eigenen
View-Origin und dem plugin-eigenen Token-Server; Frames nur von explizit
freigegebenen YouTube-Origins; Medien und Bilder nur von deklarierten Origins.
Die Core-Fenster behalten ihre bestehende CSP. Eine CSP ist keine Sandbox gegen
einen kompromittierten Chromium-Prozess.

## Bedrohungen und Einschätzung

| Bedrohung | Auswirkung | Schutz / Einschränkung |
|---|---|---|
| Bösartiges Main-Plugin | Dateisystem-/Prozesszugriff mit Benutzerrechten, potenziell vollständige Kompromittierung | Windows: AppContainer, Low Integrity, Job Object, keine Netzwerk-Capability (13/13 Token-Probe); Linux/macOS: keine OS-Sandbox, Start fail-closed; vm-Ausbruch innerhalb des AppContainers bleibt Restrisiko |
| Bösartiges Renderer-Plugin | Zugriff auf fremde Plugin-Daten oder Core-APIs | eigene sandboxed View, eigene Session, minimales Preload, Broker-Identität aus WebContents-ID, CSP |
| Gefälschte Plugin-ID / fremder IPC-Aufruf | Ausführung privilegierter Operationen unter fremder Identität | Broker ignoriert übermittelte IDs; WebContents-/Host-Token-Bindung; Test A/B |
| Fremde Assets lesen | Preisgabe von Plugin-Dateien | Token-Pfad + View-Origin-Bindung + Pfad-/Symlink-Schutz |
| Fremde Einstellungen/Storage lesen oder ändern | Datenmanipulation, Rechteausweitung | plugin-eigene Namespaces, geschützte Core-/Sicherheitsschlüssel, Broker-Tests |
| Fremde Provider übernehmen | Player-Übernahme, Absturz anderer Plugins | Owner-Prüfung in `PlayerManager` und Broker, Dispose bei Deaktivierung |
| Fremde WebSession verwenden | Session-/Token-Diebstahl | Session-Partition pro Plugin, authentifizierte Plugin-ID, getrennte Origins |
| Unberechtigte externe Requests / SSRF | Zugriff auf interne Dienste, Datenabfluss | Origin-Allowlist, Redirect-Prüfung, DNS-/Private-IP-Block, Session-Request-Prüfung |
| YouTube-/OAuth-Regression | Funktionsverlust | Capability-Origins, eigene WebSession, gezielte CSP-Freigaben; realer YouTube-/OAuth-Lauf auf diesem Host nicht durchgeführt |
| Kompromittierte npm-Abhängigkeit | Codeausführung beim Build oder zur Laufzeit | Lockfile, CI, Dependabot; offene npm-Hinweise bleiben sichtbar |
| Manipuliertes Update-Artefakt | Ausführung einer schädlichen Version | HTTPS, Manifestvalidierung, SHA-256/Ed25519, ZIP-/Pfadschutz, Rollback |
| Plugin-Absturz/Endlosschleife | Anwendungsausfall | eigener Utility-Prozess, Crash-Erkennung, begrenzte Neustarts, Broker-Dispose |
| Offenlegung von Diagnoseinformationen | Preisgabe lokaler Pfade/Daten | Diagnose nur im Settings-Kontext, Export durch Benutzer |

## Implementierte Schutzmaßnahmen

- Renderer-Plugin-Isolation mit eigenem `WebContentsView`, Session, Preload,
  Origin und CSP;
- Main-Plugin-Isolation im Utility-Prozess mit eingeschränktem Loader;
- zentraler Broker mit Identität aus WebContents-ID bzw. Host-Token;
- idempotente, kontextgebundene Abonnements und Cleanup bei Rebind,
  Policy-Ersetzung und Deaktivierung;
- erneute Identitätsprüfung nach asynchronen Handlern (fail closed);
- einheitlicher Push-Envelope für alle Broker- und Hook-Nachrichten;
- Capability-/Permission-Prüfung am tatsächlichen Zugriffspunkt;
- Plugin-eigene Storage-/Settings-/Asset-/Provider-/WebSession-Namespaces;
- Token-HTTP-Server mit View-Origin-Bindung und sofortiger Abmeldung;
- Netzwerk-Origin-Allowlist, Redirect-Prüfung, DNS-Pinning und
  Private-IP-Schutz;
- Lifecycle-Cleanup bei Deaktivierung, Entfernung, Update, Rescan und Crash;
- Rate-Limits und Audit-Log für Broker-Aufrufe;
- automatisierte Angriffs-, Funktions-, Performance- und Electron-Tests.

## Verbleibende Risiken

1. **OS-Sandbox nur unter Windows nachgewiesen.** Unter Windows läuft der
   echte `MainPluginHost` im AppContainer mit Low Integrity, Job Object und
   ohne Netzwerk-Capability (`electron-main-sandbox-probe.test.js`, 13/13).
   Linux und macOS haben keine implementierte OS-Sandbox; dort bricht der
   Start fail-closed ab. Innerhalb des AppContainers bleibt ein
   vm-/Chromium-Ausbruch als Restrisiko, erreicht aber nicht mehr die
   Benutzerrechte des Core-Prozesses.
2. **vm-Ausbruch.** Host-Objekte im Plugin-Kontext können theoretisch genutzt
   werden, um an der Allowlist vorbei Node-Funktionen zu erreichen. Das
   Permission-Modell blockiert dann Schreibzugriffe/Prozesse außerhalb der
   freigegebenen Pfade, aber nicht alle APIs (u. a. Netzwerk).
3. **Chromium-Angriffsfläche.** Die Renderer-Sandbox ist so stark wie Chromium;
   ein 0-day ist nicht ausgeschlossen.
4. **Core-Fenster bleiben `sandbox: false`.** Sie führen zwar keinen
   Plugin-Code mehr aus, bleiben aber privilegierte Renderer.
5. **Netzwerk ist logisch, nicht physisch getrennt.** Die Policy wird im
   Main-Prozess und in der Plugin-Session durchgesetzt; ein kompromittierter
   Main-Prozess könnte theoretisch daran vorbei operieren.
6. **Session-Netzwerkprüfung ist TOCTOU-anfällig.** Die Electron-Session prüft
   DNS vor der Anfrage, pinnt die Verbindung aber nicht selbst; Chromium kann
   den Namen danach erneut auflösen. Der Broker-Client pinnt; direkte
   Renderer-Requests haben diese Lücke.
7. **YouTube/OAuth/Radio wurden auf diesem Host nicht sichtbar durchgespielt.**
   Die automatisierten Tests prüfen die Isolationsgrenzen und den
   Utility-Prozess, nicht jeden externen Anbieterfluss.
8. **Main-Prozess-Vertrauensgrenze.** Broker, `PluginViewHost` und
   `MainPluginHost` laufen im selben privilegierten Main-Prozess. Die
   Identitäts-, Rechte- und Lifecycle-Prüfungen sind dort technisch
   durchgesetzt, können aber von einem bereits kompromittierten Main-Prozess
   umgangen werden.
9. **Interne Hook-Subscriptions sind keine RPC-Methoden.** Sie werden über den
   Broker gehalten und mit dem Main-Kontext abgeräumt, unterliegen aber nicht
   den normalen RPC-Rate-Limits. Sie sind Lifecycle-Callbacks und keine
   privilegierten Anfragen.


## Akzeptanzkriterien für eine spätere Sicherheitsfreigabe

- Main-Plugins laufen in einer echten OS-Sandbox mit minimalen Rechten.
- Renderer-Plugins haben nachweislich keine gemeinsamen Kontexte oder
  Session-Daten.
- IPC-/Broker-Handler validieren Absender, Payloads und Rechte serverseitig.
- Angriffstests decken fremde IDs, Assets, Storage, Settings, Provider,
  Sessions und Netzwerkziele ab.
- YouTube, OAuth und Radio werden auf Windows und Linux real durchgespielt.
- Hohe/kritische Abhängigkeitslücken sind behoben oder begründet.
- Release-Artefakte und Lizenzen sind verifiziert.

Bis dahin darf WebRadio nicht mit dem Versprechen beworben werden, dass
Drittanbieter-Plugins vollständig sandboxed oder sicher isoliert seien.

---

## Phase 4 – OS-Grenze für Main-Plugins (2026-12-08)

Für Windows 11 gilt zusätzlich zur vm-/Broker-Grenze:

| Bedrohung | Maßnahme | Nachweis |
| --- | --- | --- |
| Ausbruch aus dem Plugin-Prozess | AppContainer ohne Capabilities, Low IL | Token: AppContainer=1, Integrity Low |
| Zugriff auf Projekt/Profil/Credentials | ACLs nur für Runtime, Bootstrap, Plugin-Ordner; sonst EPERM | OS-Probe: projectFile/projectWrite/userProfileFile |
| Direkte Netzwerkverbindung | keine `internetClient`-Capability | OS-Probe: externalTcp=EACCES |
| Kindprozesse | Job Object, ActiveProcessLimit=1 | Token: InJob=1 |
| Umgebungs-Injection | sanitisierte Umgebung, kein geerbtes NODE_OPTIONS | Launcher-Code + Tests |
| Unbemerkter ungeschützter Start | Verifikationszeile vor Resume; fail-closed | electron-main-sandbox-probe 13/13 |
| Pipe-/Handle-Missbrauch | nur stdin/stdout/stderr in der Handle-Liste | Launcher-Code |

**Residualrisiken:** Electron-/V8-Schwachstellen innerhalb des Containers,
einmalige Elevation für die Elternkette, unsignierter Launcher, keine
Restricted SIDs. Linux/macOS sind nicht implementiert (fail-closed); sie
dürfen nicht als verifiziert gelten.
