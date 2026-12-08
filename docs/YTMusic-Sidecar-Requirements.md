# YT-Music-Sidecar – Sicherheitsanforderungen (Phase 3/4)

Stand: 2026-12-07, Freebuff LOCAL. **Nicht implementiert. Bewusst deaktiviert.**

## Ausgangslage

Die installierte MediaHub-0.12.0-Bridge `ytmusic-bridge.js` verlangt
`fs`, `http`, `readline` und `child_process`. Diese Module werden im
Main-Plugin-Loader absichtlich blockiert. `PluginWorkerRuntime` ersetzt die
Datei ausschließlich für `pluginId === "mediahub"` durch einen reinen
vm-Stub:

```js
{ available: false, reason: "secure-bridge-pending-phase-4" }
```

Der Stub führt keinen Plugin-Code aus, öffnet keinen Port und gibt keine
Rechte. MediaHub-Initialisierung und klassischer Mixer-Fallback bleiben
funktionsfähig.

## Warum kein direkter Weg zulässig ist

Eine Freigabe von `fs`, `http`, `readline` oder `child_process` im
Plugin-Kontext würde die bestehende Broker-/Node-Permission-Grenze
aushebeln. Auch ein Plugin-gesteuerter lokaler HTTP-Server oder eine freie
Kommandozeile wäre eine allgemeine Prozess- und Netzwerkfreigabe. Das ist mit
Default Deny und Least Privilege nicht vereinbar.

## Zielarchitektur (falls später freigegeben)

Ein Sidecar darf nur als **vom Core gestarteter, fest verdrahteter Helper**
existieren:

- Start und Beendigung ausschließlich durch den Core, nicht durch das Plugin.
- Fester ausführbarer Pfad und feste Argumentliste; keine Plugin-Argumente,
  keine Shell, kein `PATH`-Lookup.
- Eigene OS-Sandbox vor dem Laden von Drittanbieter-Code; ein
  Utility-Prozess allein oder ein VM-Kontext ist keine OS-Sandbox.
- Keine allgemeine Dateisystemberechtigung; nur ein explizit benötigter,
  read-only Hilfsbereich, falls unvermeidbar.
- Kein allgemeiner lokaler HTTP-Server. IPC ausschließlich über einen
  authentifizierten, größenbegrenzten Kanal (z. B. ein vom Core erzeugter
  Socket/Handle); keine frei wählbaren Endpunkte.
- Keine Weitergabe von Proxy-Credentials, HMAC-Schlüsseln, Host-Tokens oder
  Egress-Tokens an das Plugin.
- Fest definierte Nachrichtenformate, Request-/Rate-Limits, Timeout- und
  Größenlimits; jede Funktion mit eigener Berechtigungsprüfung.
- Das Sidecar erhält nur die minimal notwendigen externen Ziele; DNS/IP-
  Prüfung und Redirect-Neubewertung laufen über dieselbe Egress-Grenze.
- Beendigung bei Plugin-Deaktivierung, Identitätswechsel, ungültigem Token
  oder fehlgeschlagener Sandbox; kein ungeschützter Fallback.
- Der Core protokolliert den tatsächlichen Isolationsstatus des Sidecars.

## Harte Voraussetzungen vor einer Implementierung

1. Nachweisbare OS-Isolation auf der Zielplattform (mindestens Windows 11
   für die primäre Umgebung), inklusive positivem Runtime-Nachweis aus dem
   gestarteten Sidecar.
2. Eine native Launcher-/Helper-Komponente oder eine nachweislich
   gleichwertige, bereits vorhandene Plattform-API; Installation und
   Signierung bedürfen einer gesonderten Freigabe.
3. Ein Konzept für Updates und Schlüsselverwaltung des Helpers.
4. Ein Test mit einem nicht persönlichen, isolierten Testkonto bzw. einem
   Mock-Provider; echte YT-Music-Konten sind ohne Freigabe nicht zulässig.
5. Eine unabhängige Sicherheitsprüfung der IPC- und Prozessgrenzen.

## Aktueller Status

- Echte YT-Music-Engine: **BLOCKIERT**.
- Sidecar: **NICHT DURCHGEFÜHRT / NICHT IMPLEMENTIERT**.
- Keine neue native Abhängigkeit und keine Systemkomponente installiert.
- Die übrige MediaHub-Wiedergabe und der klassische Mixer bleiben verfügbar.
