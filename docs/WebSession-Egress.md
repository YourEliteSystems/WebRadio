# WebSession-Egress (Phase 2)

**Status:** im lokalen Labor implementiert und getestet – **keine Produktionsfreigabe**
**Stand:** 2026-12-07
**Electron:** 44.4.1

Dieses Dokument beschreibt den tatsächlichen Phase-2-Pfad. Es ist keine
Behauptung einer vollständigen Netzwerk-Sandbox und keine Freigabe für
Produktion oder gepackte Builds.

## Aktivierung

Der Egress-Pfad für WebSessions ist opt-in:

```js
PluginWebSessionManager.configureEgress({
  registry: egressRegistry,
  labTargetOrigins: ["http://127.0.0.1:<port>"]
});
```

Ohne diesen Aufruf bleibt der bisherige, produktionsgesperrte WebSession-Pfad
unverändert. `Application` aktiviert ihn ausschließlich nach einem
erfolgreichen `PluginEgressLabRuntime.startFull()` im lokalen Labor und
deaktiviert ihn beim Egress-Shutdown.

## Ablauf

```text
webSession.create()                 synchron
  → WebContentsView + persist:plugin-<id>-<session>-<hash>
  → Registry.bindSessionPartition()
  → Registry.registerWebContents()  asynchron
  → eigener Utility-Proxy + Credential + READY
  → load()/openLogin()/reload() warten auf READY
  → exakter Profil-Port via resolveProxy()
  → loadURL()
```

`create()` löst keine externe Navigation aus. Schlägt die Profilvorbereitung
fehl, wird die View geschlossen, der Zustand ist `error`, und jedes spätere
`load()`/`reload()` endet mit `EGRESS_NOT_READY`. Es gibt keinen direkten
Fallback.

## Profile und Partitionen

- Jede WebSession besitzt eine eigene Partition und ein eigenes Profil.
- Zwei Sessions desselben Plugins bleiben getrennt.
- Zwei Plugins bleiben getrennt.
- Die Registry ist die einzige Instanz für `setProxy()`/`resolveProxy()`.
- Cookies/Cache/Storage bleiben partitioniert.
- Beim Zerstören der View – auch unerwartet – wird die Zuordnung gelöst, das
  Profil blockiert und der Worker beendet.
- Eine geänderte Policy beendet eine bestehende Session fail-closed
  (`POLICY_CHANGED`), statt alte Rechte weiterzuverwenden.

## Ressourcen-Policy

Im Egress-Modus entscheidet eine gemeinsame, typbewusste Prüfung sowohl im
`webRequest.onBeforeRequest` als auch in den Electron-Navigationsereignissen.
Es gibt keine zweite, abweichende URL-Regel.

| Ressourcentyp | Erlaubte Origins |
|---|---|
| Top-Level-Navigation (`mainFrame`) | `webSessionOrigins`, `webSessionOauthOrigins`, exakte Lab-Origins |
| Iframe (`subFrame`) | Base + `webSessionIframeOrigins` (OAuth ausgeschlossen) |
| Bild (`image`) | Base + `webSessionImageOrigins` (OAuth ausgeschlossen) |
| Medien (`media`) | Base + `webSessionMediaOrigins` (OAuth ausgeschlossen) |
| WebSocket (`webSocket`) | ausschließlich `webSessionWebsocketOrigins` + Lab-WS |
| Script/Style/XHR/Font/Other | Navigation-Origins |

Zusätzliche Regeln:

- nur HTTPS/WSS; im Labor exakte `http://127.0.0.1:<port>`-Origins;
- keine Wildcards, keine Subdomain-Freigabe, keine Benutzername/Passwort-URLs;
- private/reservierte Ziele werden ohne Lab-Ausnahme abgelehnt;
- `data:`/`blob:` sind nur für Subressourcen zulässig, nicht als Top-Level-Navigation;
- Redirects laufen erneut durch dieselbe Prüfung;
- unbekannte Schemata und fremde Origins werden fail-closed blockiert.

Die OAuth-Origins sind ausschließlich Top-Level-Navigationen. Sie werden nicht
automatisch zu Script-, XHR-, API-, Bild-, Medien- oder Iframe-Origins. Die
restriktive Nachprüfung vom 2026-12-07 hat die frühere Mengenbildung
korrigiert: `iframe`, `image` und `media` enthalten nur noch die deklarierten
WebSession-Origins plus die jeweilige eigene Ressourcen-Origin, nicht mehr die
OAuth-Origins. `phase2-websession-policy.test.js` prüft diese Trennung
explizit (11/11).

Die typgebundene Prüfung gilt jetzt **auch ohne Egress-Proxy**. Frühere
Versionen erlaubten im Normalbetrieb pauschal jedes HTTPS/WSS-Ziel; das war
eine generelle Netzwerkfreigabe. Jetzt wird jede Anfrage gegen die exakten
WebSession-/Capability-Mengen geprüft. Ohne aufgelöste Policy bleibt nur die
Manifest-Origin-Menge, alles andere ist fail-closed. Der echte Electron-Test
prüft weiterhin den Egress-Pfad; der zusätzliche Node-Test deckt den
Normalbetrieb ohne Egress ab.

## Proxy-Authentifizierung

Der Login-Handler liefert Credentials nur bei:

1. `authInfo.isProxy === true`,
2. exaktem, zu einem READY-Profil gehörenden Proxy-Port,
3. laufendem Worker mit demselben Port,
4. bei vorhandenem WebContents: exakter Session-/Partitionszuordnung,
5. bei `webContents === null`: exakter Ziel-Origin im WebSession-Profil
   (`webSessionOrigins`, OAuth-, Bild-, Medien-, Iframe-, WebSocket-Origins,
   Lab-Origins).

`externalOrigins` und allgemeine Capability-Origins werden für
WebSession-Profile **nicht** in die Null-WebContents-Auth-Menge übernommen.
Fremder Port, fremde Partition, fremde Origin oder blockiertes Profil ergeben
`callback()` ohne Credentials.

## Service Worker

Im echten Electron-Lauf wurde ein lokaler Service Worker registriert und sein
Netzwerkzugriff über denselben Proxy geführt. In diesem Lauf ordnete Electron
die Login-Ereignisse dem WebContents der Seite zu; ein echtes
`webContents === null`-Ereignis wurde dabei nicht beobachtet. Der
Null-WebContents-Pfad ist deshalb zusätzlich direkt über den installierten
Login-Handler und die Registry-Originprüfung getestet. Das ist ein
Laufzeitnachweis für den Handler, aber kein Nachweis, dass jede
Electron-Version Service-Worker-Anfragen ohne WebContents meldet.

## Tests

| Test | Ergebnis |
|---|---|
| `node scripts/tests/phase2-websession-policy.test.js` | 11/11 bestanden (inkl. Normalbetrieb, Policy-Entzug und DNS-Private-Antwort) |
| `electron scripts/tests/electron-websession-egress.test.js` | 17/17 bestanden |
| `node scripts/tests/web-session.test.js` | 33/33 bestanden |
| `node scripts/tests/egress-lab-startup.test.js` | 10/10 bestanden |
| `node scripts/tests/egress-lab.test.js` | 39/39 bestanden |
| `node scripts/tests/egress-network.test.js` | 17/17 bestanden |
| `node scripts/tests/egress-assets.test.js` | 6/6 bestanden |
| `electron scripts/tests/electron-egress-lab.test.js` | 23/23 bestanden |

Der echte WebSession-Test prüft unter anderem: kein Laden vor READY,
Profil pro Session und pro Plugin, Cookie-Isolation, `openLogin`, `reload`,
exakten Loopback-Port, fremdes WebContents, Service-Worker-HTTP,
Proxy-Ausfall ohne Direktzugriff und Freigabe beim Zerstören.

## Grenzen

- Keine Produktionsfreigabe, keine gepackten Builds.
- Keine vollständige Netzwerk-Sandbox: Der Proxy kontrolliert Host/Port/DNS/IP;
  TLS-CONNECT-Inhalte und URL-Pfade sind für ihn nicht sichtbar.
- Die Ressourcenart wird in Electron geprüft; der Proxy prüft sie nicht.
- Service-Worker-WebSockets wurden in diesem Lauf nicht separat ausgeführt.
- Ein echter externer OAuth-Provider wurde nicht durchlaufen; OAuth-Origins
  sind über Policy- und Navigationstests abgedeckt, nicht über ein Konto.
- Ohne aktivierten Egress-Pfad wird eine WebSession mit externem Inhalt nicht mehr erzeugt; `create()` bricht mit `EGRESS_REQUIRED` ab. Damit gibt es keinen direkten WebSession-Pfad ohne Proxy mehr. Die frühere Subresource-/DNS-Rebinding-Lücke ohne Proxy ist geschlossen; lokale Assets laufen über die exakte Asset-Ausnahme.
- Live-Rechteentzug wird beim nächsten `create()`/Policy-Registrierungswechsel fail-closed beendet; eine laufende Session ohne einen solchen Core-Aufruf wird nicht periodisch neu geprüft.

---

## Phase 3 – verbindliche Egress-Pflicht (2026-12-08)

- Jede Plugin-View (Vanilla, React, WebContentsView, wiederhergestellte
  Session) erhält vor dem ersten externen Laden ein Egress-Profil.
- `PluginEgressRegistry` unterscheidet `enabled` (Pflicht) von `labMode`
  (Testziele/DNS-Overrides); `isEnabled()`/`isLabEnabled()`.
- `PluginViewHost` bricht ohne READY mit einer Fehlerseite ab; es gibt keinen
  direkten Netzwerkpfad mehr.
- `PluginWebSessionManager` lehnt WebSessions ohne Egress mit
  `EGRESS_REQUIRED` ab; `_awaitEgress` wirft.
- Tests: `phase2-websession-policy.test.js` 9/9, `web-session.test.js` 33/33
  (Exit 0). Die Tests nutzen eine explizite Fake-Registry nur für die
  Policy-Prüfung; das ist kein Nachweis der realen Proxy-Kette.
