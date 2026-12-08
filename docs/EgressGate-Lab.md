# Egress Gate – Labor-Dokumentation

**Status:** EGRESS GATE – STARTINTEGRATION IM LABOR VERIFIZIERT – **keine Produktionsfreigabe**
**Stand:** 2026-12-07
**Electron:** 44.4.1
**Gültig für:** ausschließlich den lokalen Entwicklungs-Checkout

Dieses Dokument beschreibt den tatsächlich implementierten Laborbetrieb. Es ist
keine Freigabe für Produktion, keine Freigabe für Phase 2–4 und keine Aussage
über die Sicherheit eines gepackten Builds.

---

## 1. Voraussetzungen

- Entpackter WebRadio-Entwicklungs-Checkout (kein `app.asar`, kein Installer).
- `package.json` mit `name: "webradio"` und `devDependencies.electron`.
- Vorhandene Datei `electron/main.js`.
- Electron 44.4.1 aus der Projektinstallation.
- Ein lokaler, unbenutzter Loopback-Portbereich; keine Firewall- oder
  DNS-Systemänderungen.
- Das Labor benötigt **keine** externen Dienste, keine echten Konten und keine
  Produktionsdatenbank.

Das Labor ist absichtlich nicht über eine Einstellung in der Anwendung
aktivierbar. Es gibt keinen Renderer-Schalter und keine persistente
Konfiguration.

---

## 2. Sichere Laboraktivierung

Die Aktivierung wird **einmal** beim Application-Start in
`Application._checkEgressLabEnvironment()` über
`evaluateEgressLabActivation()` entschieden. Das Ergebnis wird eingefroren und
von Registry, Supervisor, Runtime und ViewHost nur noch gelesen. Keine dieser
Komponenten wertet eigene Umgebungsvariablen aus.

Alle Bedingungen müssen gleichzeitig erfüllt sein:

1. `app.isPackaged === false`.
2. `process.defaultApp === true` (Electron wird mit einem Skript/Verzeichnis
   gestartet, nicht als gepackte Anwendung).
3. `NODE_ENV === "development"`. Ein **fehlendes** `NODE_ENV` gilt
   ausdrücklich **nicht** als Development.
4. `WEBRADIO_EGRESS_LAB=1`.
5. `WEBRADIO_EGRESS_LAB_CONFIRM=I_UNDERSTAND_THE_RISKS`.
6. `app.getAppPath()` ist ein erkennbarer WebRadio-Entwicklungs-Checkout:
   `package.json` mit `name: "webradio"`, `devDependencies.electron` und
   vorhandener `electron/main.js`.

Start im Projektverzeichnis (Git Bash):

```bash
NODE_ENV=development \
WEBRADIO_EGRESS_LAB=1 \
WEBRADIO_EGRESS_LAB_CONFIRM=I_UNDERSTAND_THE_RISKS \
npm start
```

### Ungültige Aktivierung

Fehlt eine Bedingung, wird:

- keine Egress-Komponente erzeugt,
- keine Session verändert,
- kein Plugin in einen Labormodus versetzt,
- kein Proxy oder Blackhole gestartet,
- nur eine Diagnosezeile mit dem Ablehnungsgrund geschrieben.

Der normale WebRadio-Start bleibt unverändert. Die Ablehnungsgründe sind
`LAB_FLAG_MISSING`, `LAB_CONFIRM_MISSING`, `LAB_PACKAGED_BUILD`,
`LAB_NODE_ENV_MISSING`, `LAB_NODE_ENV_NOT_DEVELOPMENT`,
`LAB_NOT_DEFAULT_APP`, `LAB_NOT_DEV_CHECKOUT`, `LAB_APP_PATH_MISSING` und
`LAB_INVALID_ENV`.

Ein gepackter Build kann das Labor daher auch mit gesetzten Flags nicht
aktivieren. Die Entscheidung kann nach dem Start nicht mehr geändert werden.

---

## 3. Startablauf

Reihenfolge in `Application.initializePlugins()`:

```text
Application-Start
  → Aktivierungsprüfung (einmalig, unveränderlich)
  → Blackhole-Listener (127.0.0.1, ephemerer Port)
  → Utility-Proxy für das Control-Profil
  → Start-Handshake + Listener-/Port-Validierung
  → Health-Preflight (407 ohne Auth, 200 mit Auth)
  → Registry erhält Blackhole-Port und Lab-Ziel-Origins
  → PluginHttpServer.start()
  → ausschließlich Fixture-Plugin laden
  → Session/Partition → Registry-Profil → setProxy → resolveProxy
  → lokaler Asset-Preflight (Script, ES-Modul, CSS, Bild, HMAC/CORS)
  → Sicherheitstests (Control-Auth, Loopback, Blackhole, Plugin-Auth, READY)
  → Egress Gate ready
  → splash: "Egress Gate ist im Labor bereit"
```

Im Laborzweig wird der normale `PluginManager` **nicht** initialisiert und
keine Plugin-Discovery ausgeführt. Der Runtime-Code prüft vor dem Laden
ausdrücklich, dass `PluginManager.isInitialized() === false` gilt und der
Plugin-Bestand leer ist. Danach darf genau ein Asset-Plugin und genau eine
View existieren: `egress-lab-test`.

Mehrfache `start()`-Aufrufe werden über eine gemeinsame Start-Promise
(Single-Flight) zusammengeführt. Ein Shutdown während des Starts verhindert
einen späteren Proxy-Start; die Runtime prüft nach jedem asynchronen Schritt
ihren Stoppzustand.

### Splash-Progress

Der vorhandene Splash und `BootupDiagnostics` werden verwendet; es gibt keine
zweite Fortschrittsanzeige. Die Schritte sind:

| Marker | Anzeige |
|---|---|
| `egress-lab-check` | Egress-Laborumgebung wird geprüft… |
| `egress-blackhole` | Netzwerk-Schutz wird vorbereitet… |
| `egress-proxy-start` | Egress Proxy wird gestartet… |
| `egress-proxy-health` | Proxy-Verbindung wird geprüft… |
| `egress-profiles` | Egress-Profile werden vorbereitet… |
| `egress-test-plugin` | Test-Plugin wird isoliert geladen… |
| `egress-assets` | Lokale Plugin-Assets werden geprüft… |
| `egress-security-tests` | Egress-Sicherheitstests werden ausgeführt… |
| `egress-ready` | Egress Gate ist im Labor bereit |

Der Fortschritt wird in `setProgress()` mit `Math.max` monoton gehalten und
kann nicht rückwärts laufen. Fehler werden über den vorhandenen
`BootupDiagnostics`-Fehlerpfad sichtbar; die Splash-Anzeige nennt den
fehlgeschlagenen Schritt. Ein fehlgeschlagener Egress-Schritt führt zum
Startabbruch des Labors, nicht zu einem stillen Weiterlaufen mit halb
konfiguriertem Egress. Es werden keine Credentials, Tokens, HMAC-Werte oder
internen Ports im Splash angezeigt.

---

## 4. Proxy-Lifecycle

Der Proxy läuft in einem dedizierten Electron-`utilityProcess`, gestartet mit
`utilityProcess.fork()` aus `PluginEgressProxySupervisor`. Der Worker lädt
keinen Plugin-Code und führt keine Plugin-Module aus.

### Start

1. Supervisor erzeugt pro Profil ein zufälliges Credential und schreibt die
   Startnachricht über `process.parentPort`.
2. Der Worker bindet ausschließlich an `127.0.0.1` mit Port `0` (ephemer).
3. Der Worker meldet `ready` mit tatsächlicher Adresse, Port, Profil-ID und
   Generation.
4. Supervisor prüft Loopback-Adresse, gültigen Port und Generation.
5. Supervisor führt den Health-Preflight aus:
   - ohne `Proxy-Authorization` → **407**,
   - mit korrektem Basic-Credential → **200** und passende Profil-ID.
6. Erst danach meldet der Supervisor das Profil als `running`; die Registry
   darf `setProxy()` anwenden.

Der Supervisor verwendet eine Nonce im Handshake, damit verspätete oder fremde
Worker-Nachrichten nicht akzeptiert werden. Ein Start-Timeout, eine falsche
Bind-Adresse oder ein fehlgeschlagener Health-Check führen fail-closed zum
Startfehler.

### Laufender Betrieb

- HTTP-Anfragen und `CONNECT` werden nach Authentifizierung und Zielprüfung
  weitergereicht.
- WebSocket-Upgrades werden als `CONNECT`-artiger Tunnel unterstützt.
- Hop-by-hop-Header und das Proxy-Credential werden entfernt; das Credential
  gelangt nicht an das Ziel.
- DNS wird ausschließlich im Worker aufgelöst. Die geprüfte IP wird für den
  Socket-Aufbau verwendet (IP-Pinning); es gibt keine zweite Auflösung durch
  Chromium oder den Main-Prozess.
- Asset-Anfragen an `/plugins/<token>/…` werden mit dem Profil-HMAC
  `v1.<profileId>.<hmac>` geprüft. Der HMAC-Header wird vor dem lokalen
  Asset-Server entfernt.
- Das Control-Profil dient ausschließlich Health- und Sicherheitsprüfungen; es
  erhält keine Plugin-Session.

### Ausfall und Neustart

- Prozessende, Absturz oder Health-Fehler blockieren das Profil sofort.
- Die Registry stellt die betroffene Session auf den Blackhole-Proxy um
  (`setProxy("PROXY 127.0.0.1:<blackhole-port>")`) und schließt laufende
  Verbindungen.
- Ein Neustart erfolgt nur kontrolliert mit Backoff und Generationenzähler.
- Nach dem konfigurierten Neustartlimit wird das Profil dauerhaft blockiert;
  der Worker wird beendet und nicht erneut gestartet.
- Alte Credentials und alte Proxy-Ports werden nach einem Ausfall nicht
  stillschweigend weiterverwendet.

### Shutdown

1. Login-Handler entfernen.
2. Test-View zerstören; Registry blockiert und entfernt das Profil.
3. Registry-Shutdown: alle Profile blockieren, Blackhole anwenden.
4. Supervisor-Shutdown: Health-Timer, Restart-Timer und Worker beenden.
5. Blackhole-Listener schließen.
6. Credentials, HMAC-Schlüssel und Profilzuordnungen verwerfen.

`Application.shutdown()` ruft den Egress-Shutdown auch dann auf, wenn die
Application-Initialisierung nie vollständig abgeschlossen wurde.

---

## 5. Profile, Sessions und Electron-Authentifizierung

- Eine Session/Partition besitzt höchstens ein Egress-Profil.
- Eine WebContents-ID gehört genau einer Partition.
- Mehrere WebContents derselben Session teilen das Profil.
- Unterschiedliche Partitionen desselben Plugins bleiben getrennt.
- Nur die Registry verändert `setProxy()`/`resolveProxy()`.
- Nach der letzten View wird das Profil sofort blockiert und zerstört; es bleibt
  kein nutzbares Profil zurück.

In Electron 44.4.1 wurde das reale Verhalten von `app.login` geprüft:

- `authInfo.isProxy === true`,
- `authInfo.port` ist der **Proxy-Port** des Profils,
- `authInfo.realm`, `details.url`, `details.firstAuthAttempt` und
  `webContents` sind vorhanden.

Der Login-Handler liefert Credentials nur, wenn:

1. `authInfo.isProxy === true`,
2. der Port exakt zu einem READY-Profil gehört,
3. die `webContents.session` exakt zur Partition dieses Profils gehört.

Bei `webContents === null`, fremdem Port, abweichender Partition oder nicht
mehr READY-Profil wird `callback()` ohne Credentials aufgerufen und ein
Auth-Fehler gezählt. Es gibt kein globales Proxy-Passwort als Ausweichlösung.
Electron 44.4.1 exponiert `session.partition` nicht zuverlässig; deshalb bindet
der ViewHost die bekannte Partition beim Erzeugen der View an die Session. Die
Bindung stammt aus dem internen View-Eintrag, nie aus Renderer-Eingaben.

---

## 6. Blackhole und Fail-Closed

Der Blackhole ist ein echter TCP-Listener auf `127.0.0.1` mit ephemerem Port.
Er nimmt Verbindungen an und schließt sie sofort, ohne Daten weiterzuleiten.

Blockierte Profile:

- erhalten `PROXY 127.0.0.1:<blackhole-port>` als einzige Proxy-Regel,
- akzeptieren keine externen Requests,
- laufen nicht auf `DIRECT`, PAC oder SOCKS,
- verlieren ihre laufenden Verbindungen.

`DIRECT` in `resolveProxy()` ist ein harter Fehler. Schlägt `setProxy()` oder
`resolveProxy()` fehl, wird die View blockiert und nicht geladen. Ein
Proxy-Ausfall darf niemals einen direkten Fallback erlauben.

Der Electron-Laufzeittest beendet den Proxy während des Betriebs und prüft
serverseitig, dass der lokale Testendpunkt danach **keine** direkte Anfrage
mehr erhält. Zusätzlich wird geprüft, dass `resolveProxy()` den Blackhole-Port
liefert und die View blockiert ist.

---

## 7. DNS- und IP-Prüfung

`PluginEgressNetwork.js` enthält die vollständige, testbare Prüfung. Der Proxy
verwendet sie für jede Zielauflösung.

### IPv4

Abgelehnt werden unter anderem:

- `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`,
- `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`,
- `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15`,
- `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`,
- Broadcast- und ungültige Adressen.

### IPv6

Abgelehnt werden unter anderem:

- Unspecified (`::`), Loopback (`::1`),
- IPv4-mapped (`::ffff:0:0/96`) und IPv4-compatible (`::/96`),
- NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`),
- Discard-only (`100::/64`),
- Dokumentationsbereiche (`2001:db8::/32`),
- Benchmarking (`2001:2::/48`),
- Unique Local (`fc00::/7`), Link Local (`fe80::/10`),
- Multicast (`ff00::/8`),
- Teredo (`2001::/32`), 6to4 (`2002::/16`) und weitere reservierte
  Spezialbereiche.

### DNS-Regeln

- Alle A- und AAAA-Antworten werden geprüft, nicht nur der erste Treffer.
- CNAME-Ketten werden aufgelöst und einbezogen.
- Sobald **eine** Antwort privat/reserviert ist, wird der gesamte Host
  abgelehnt. Ein öffentlicher Treffer darf eine private Antwort nicht
  kompensieren.
- Der Socket wird ausschließlich mit einer bereits geprüften IP verbunden;
  keine zweite DNS-Auflösung beim Verbindungsaufbau.
- Ein Retry ist nur mit bereits geprüften öffentlichen IP-Kandidaten erlaubt.
- DNS-Fehler führen zu Fail-Closed.
- IPv4 und IPv6 werden gleich behandelt.

Für proxied Plugin-Profile liegt DNS und Pinning ausschließlich beim Proxy. Die
frühere `webRequest`-DNS-Prüfung ist für diese Profile deaktiviert
(`skipDns`), damit keine zweite Auflösung entsteht. Die Session-Policy erlaubt
nur die exakte lokale Asset-Origin und die vom Runtime registrierten
Lab-Test-Origins; Letztere sind exakte `http://127.0.0.1:<port>`-Einträge ohne
Wildcards.

---

## 8. Lokale Assets, HMAC und CORS

Der Asset-Server `PluginHttpServer` bedient ausschließlich:

- die exakte registrierte Loopback-Origin `http://127.0.0.1:<port>`,
- den Token-Pfad `/plugins/<token>/…`,
- registrierte View-Origins des jeweiligen Plugins.

Geprüft und im echten Electron-Lauf bestätigt:

- Script, ES-Modul, CSS und Bild werden geladen.
- `OPTIONS`-Preflight liefert **204** und erlaubt
  `X-WebRadio-Egress` sowie `OPTIONS`/`GET`/`HEAD`.
- HMAC für `OPTIONS`, `GET` und `HEAD`.
- Bindung an Profil, Port, Generation und Token-Pfad.
- Fremder Token → 404; fremde View-Origin → 403.
- `Host: localhost:<port>` → 403.
- `Host: [::1]:<port>` → 403.
- Fremder Host → 403.
- Fehlender/falscher HMAC am Proxy → 403.
- Ein Redirect wird nicht als Umgehung akzeptiert.

Der HMAC-Schlüssel liegt ausschließlich bei Main/Registry und im
Proxy-Utility-Prozess. Er wird niemals an den Renderer ausgeliefert. Der
HMAC-Header wird vor der Zustellung an den Asset-Server entfernt.

---

## 9. Test-Plugin und Labor-Allowlist

Verwendet wird ausschließlich:

`scripts/tests/fixtures/egress-lab-plugin/`

Bestandteile:

- `plugin.json` – Manifest `egress-lab-test`, **kein** `main`-Skript.
- `renderer.js` – registriert das Plugin, lädt Modul, CSS und Bild und meldet
  `window.__egressLabAssetState`.
- `module.js` – ES-Modul.
- `style.css`, `image.svg` – lokale Asset-Prüfungen.

Im Labor:

- wird der normale Plugin-Bestand nicht entdeckt und nicht gestartet,
- wird MediaHub nicht gestartet,
- werden keine normalen Renderer- oder Main-Plugins geladen,
- werden keine Benutzer-Plugins, Plugin-Daten oder Konfigurationen verändert,
- wird keine Plugin-Discovery ausgeführt,
- muss der PluginManager uninitialisiert und leer sein.

Der Runtime prüft nach dem Laden ausdrücklich, dass genau ein Asset-Plugin und
genau eine View existieren. Der Electron-Test bestätigt zusätzlich
`PluginManager.isInitialized() === false`.

---

## 10. Test-Harness

`PluginEgressLabHarness` stellt reproduzierbar bereit:

- lokalen HTTP-Testserver auf `127.0.0.1`,
- echten Blackhole, Supervisor, Registry und Runtime,
- das Fixture-Plugin über den echten `PluginHttpServer`,
- Login-Aufzeichnung (`onLogin`) für `app.login`-Tests,
- Proxy-Anfragen und direkte Zielanfragen mit serverseitigem Protokoll,
- Proxy-Kill und Nachweis, dass keine Direktverbindung erfolgt,
- Blackhole-Verbindungstest,
- sauberen Shutdown.

Es werden keine externen Dienste, keine System-DNS-Änderungen, keine
Firewalländerungen und keine echten Konten verwendet.

---

## 11. Tests und Nachweise

### Ausgeführte Tests

| Test | Art | Ergebnis |
|---|---|---|
| `scripts/tests/egress-network.test.js` | Unit, IP-/DNS-Grenzfälle | 17/17 bestanden |
| `scripts/tests/egress-assets.test.js` | Integration, echter `PluginHttpServer` | 6/6 bestanden |
| `scripts/tests/egress-lab-startup.test.js` | Unit/Integration, Startreihenfolge, Allowlist, Login-Fehlerpfade | 10/10 bestanden |
| `scripts/tests/egress-lab.test.js` | Integration, Registry/Proxy/Supervisor/HTTP/CONNECT/WS/Blackhole | 39/39 bestanden |
| `scripts/tests/electron-egress-lab.test.js` | **echter Electron-44.4.1-Laufzeittest** | 23/23 bestanden |
| `scripts/tests/electron-application-egress.test.js` | **echte Application-Aktivierung und `_initializeEgressLab()`** | 12/12 bestanden |
| `scripts/tests/electron-full-start.test.js` | **vollständiger `Application.start()`-Smoke-Test mit isoliertem userData** | 10/10 bestanden |
| `npm test` | vollständige bestehende Kette inkl. neuer Node-Tests | Exit 0 |

Die Electron-Tests werden separat gestartet:

```bash
npm run test:egress-electron
npm run test:egress-application
npm run test:egress-full
```

Er benötigt die Projektinstallation von Electron 44.4.1 und öffnet nur
verborgene Fenster. Er prüft unter anderem:

- echte Aktivierungsentscheidung (Development akzeptiert, gepackter Build
  abgelehnt),
- echten Utility-Proxy und Health,
- `app.login` mit `authInfo.isProxy`, `authInfo.port`, `authInfo.realm`,
  `details.url`, `details.firstAuthAttempt` und vorhandenem `webContents`,
- `setProxy()`/`resolveProxy()` und Profil-READY,
- Laden von Script, Modul, CSS und Bild über den lokalen Asset-Server,
- genau eine Test-View und keinen initialisierten PluginManager,
- eine echte Zielanfrage über den Proxy,
- Proxy-Kill: Blockierung, Blackhole und **keine** direkte Zielanfrage,
- Blackhole nimmt an und schließt,
- Proxy-Statistik vor/nach der Zielanfrage wird über den authentifizierten
  Health-Endpunkt protokolliert; der Harness meldet `proxyRequests` und
  `externalAllowed` im Bericht,
- eine kontrollierte DNS-Antwort (`dnsOverrides`) führt über den Proxy zu
  `502`/`DNS_FAILED` und damit zu Fail-Closed.

Die Runtime-Sicherheitsprüfungen enthalten zusätzlich eine echte Zielanfrage
über das Profil (`readiness-proof`) sowie einen wegwerfbaren Zweitprofil-Test:
Zielanfrage über den Proxy, Beenden des zugehörigen Workers, danach muss die
Session auf den Blackhole zeigen und ein zweiter Ladeversuch darf das Ziel
nicht mehr erreichen (`readiness-no-direct`). `markReady()` ist erst nach
diesem Nachweis möglich. Der Harness wiederholt den zerstörenden Test
anschließend am Hauptprofil.

Vor `_loadEntry()` führt der ViewHost einen lokalen Asset-Preflight in derselben
Partition aus: `app.login`, Profil-Credential und HMAC-Injection wirken dabei
exakt wie beim späteren Plugin-Load. Erst nach einem erfolgreichen GET des
Fixture-Renderers wird die eigentliche Plugin-View geladen.

Der Application-Test prüft die echte `Application._checkEgressLabEnvironment()`
und `Application._initializeEgressLab()` mit echter Runtime, echtem
Utility-Proxy, Fixture-Plugin, Assets und Shutdown. Der Full-Start-Test führt
die vollständige `Application.start()`-Kette (Splash, Storage, Window, IPC,
Lab-Start) mit einem isolierten temporären `userData`-Verzeichnis aus und
prüft, dass genau das Fixture-Plugin registriert ist, kein Main-Plugin-Host
läuft und `egress-ready` abgeschlossen ist. `egress-profiles` wird erst
abgeschlossen, wenn das Registry-Profil tatsächlich READY ist.

### Bewertungsgrenzen

- Syntaxprüfungen sind kein Funktionsnachweis.
- Unit-Tests ersetzen keinen echten Chromium-Lauf.
- Ein bestandener `resolveProxy()`-Test allein ist kein Fail-Closed-Nachweis;
  deshalb der zusätzliche serverseitige Direktzugriffs-Nachweis.
- Ein interaktiver manueller Splash-Start wurde in diesem Lauf nicht
  durchgeführt. Die Splash-Marker und die monotone Fortschrittslogik sind
  statisch und über die Runtime-/Starttests geprüft.

---

## 12. Fehlerfälle

| Fall | Verhalten |
|---|---|
| Aktivierung ungültig | keine Egress-Konfiguration, normaler Start |
| Proxy startet nicht / Timeout | Profil blockiert, Startfehler sichtbar |
| Listener nicht Loopback | Start abgelehnt, fail-closed |
| Health-Check fehlgeschlagen | Start abgelehnt, fail-closed |
| Falsches Credential | 407, keine Weiterleitung |
| Auth-Schleife | Profil blockiert, Auth-Fehler begrenzt |
| Proxy-Prozess beendet | Blackhole, Profil blockiert, kontrollierter Neustart |
| Neustartlimit erreicht | dauerhafte Blockade, kein weiterer Start |
| DNS-Fehler | keine Zielverbindung |
| Private/reservierte IP | Ablehnung des gesamten Hosts |
| `setProxy()`/`resolveProxy()`-Fehler | View wird nicht geladen |
| `DIRECT` | harter Fehler, Blockade |
| App-Shutdown während Start | Start wird abgebrochen, keine späten Worker |
| App-Shutdown im Betrieb | Profile, Worker, Blackhole und Timer beendet |

Ein Laborfehler beendet den Laborstart sichtbar. Es gibt keinen unsicheren
Normalbetrieb nach einer teilweise erfolgten Egress-Konfiguration. Der normale
Start ohne Laborfreigabe bleibt unabhängig davon unverändert.

---

## 13. Deaktivierung

1. `WEBRADIO_EGRESS_LAB` und `WEBRADIO_EGRESS_LAB_CONFIRM` entfernen (oder den
   Prozess ohne diese Variablen starten).
2. `NODE_ENV` auf einen Nicht-Development-Wert setzen oder entfernen.
3. Anwendung neu starten.

Es gibt keine persistente Laboraktivierung. Beim nächsten Start wird die
Entscheidung neu getroffen; ohne alle Bedingungen bleibt das Egress Gate aus.
Der normale WebRadio-Betrieb und die bestehenden Plugin-Funktionen bleiben
erhalten.

---

## 14. Sicherheitsgrenzen und gesperrte Phasen

**Innerhalb dieses Labors umgesetzt:**

- zentrale, unveränderliche Aktivierung,
- echter Utility-Proxy mit Loopback-Listener,
- profilgebundene Credentials und `app.login`-Zuordnung,
- vollständige IPv4-/IPv6-Prüfung und DNS-Pinning,
- echtes Fail-Closed über Blackhole,
- HMAC/CORS für lokale Assets,
- ausschließlich Fixture-Plugin,
- sichtbarer Startfortschritt und Fehleranzeige,
- echte Electron-Laufzeittests.

**Nicht freigegeben / weiterhin gesperrt:**

- Produktionsbetrieb oder Produktions-Deployment,
- Phase 2: Der WebSession-Egress ist im lokalen Labor implementiert und in
  `docs/WebSession-Egress.md` beschrieben; eine Produktionsfreigabe oder
  allgemeine Plugin-Egress-Freigabe bleibt gesperrt.
- Phase 3: externe Origins, Provider-Integrationen und Breitentests,
- Phase 4: Freigabe, Migration und Release,
- Betrieb in gepackten Builds oder Installern,
- echte externe Netzwerkziele im Labor,
- Aussagen über die Sicherheit nicht getesteter Electron-Versionen.

**Keine Produktionsfreigabe.** Dieses Labor ist ausschließlich für den lokalen
Entwicklungs-Checkout bestimmt. Änderungen an diesem Dokument bedeuten keine
Freigabe.
