# Sicherheitsmigration für Plugin-Entwickler (Beta.2)

Diese Anleitung beschreibt, wie bestehende Plugins auf das restriktive Sicherheits-, Capability- und Isolationsmodell ab WebRadio **Beta.2** migriert werden. Alle hier dokumentierten Felder, Regeln und Grenzen entsprechen dem veröffentlichten Stand im Branch `main`.

> **Wichtiger Architekturhinweis:** Plugins laufen nicht mehr im privilegierten Main-Renderer oder direkt über `require()` im Electron-Main-Prozess. Renderer-Plugins erhalten eigene sandboxed `WebContentsView`s; Main-Plugins laufen in einem Electron-`utilityProcess` mit eingeschränktem `vm`-Loader und `NODE_OPTIONS=--permission`. Privilegierte Aktionen laufen ausschließlich über den `PluginBroker`.

---

## 1. Übersicht der wichtigsten Änderungen

1. **Permissions und Capabilities sind strikt getrennt:**
   - **Permissions** regeln den Zugriff auf Core-Dienste (`events`, `storage`, `settings`, `theme`, `ui`, `navigation`, `navigation.register`, `audio`, `notifications`, `network`, `player`, `media-control`, `history`, `external-links`).
   - **Capabilities** regeln Laufzeitumgebungen, Origin-Allowlists und Spezialfunktionen (`CapabilityRegistry`: `http-origin`, `local-assets`, `external-origin`, `youtube-iframe`, `youtube-api`, `youtube-media`, `player`, `media-controls`, `web-session`, `web-session-media`, `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin`, `encrypted-media`).
2. **Kein Freifahrtschein mehr durch `permissions: ["*"]`:**
   Außerhalb des gebündelten Core-Verzeichnisses `plugins/` gewährt `*` nur noch harmlose Basisrechte (`events`, `storage`, `theme`, `ui`, `navigation`, `audio`, `notifications`, `http-origin`). Die sechs zustimmungspflichtigen Rechte (`player`, `media-control`, `settings`, `network`, `history`, `external-links`) bleiben zurückgehalten (`withheldPermissions`), bis Benutzerinnen oder Benutzer sie explizit in den Einstellungen freigeben (`userData/plugin-consents.json`).
3. **Unbekannte Capabilities werden abgelehnt:**
   `PackageValidator`, `PluginPermissions` und `PluginLoader` prüfen alle Einträge gegen `CapabilityRegistry`. Unbekannte IDs führen zur Ablehnung. `encrypted-media` ist bekannt, aber in diesem Build als `available: false` markiert und wird nie gewährt.
4. **Keine automatische Rechteausweitung aus Capabilities oder URLs:**
   - `youtube-iframe` und `youtube-api` gewähren **nicht** automatisch `youtube-media`.
   - `externalOrigins` werden **nicht** automatisch zu `<script>`-, `<img>`-, `<video>`-, `<iframe>`- oder WebSession-Rechten und erlauben keinen direkten Renderer-`fetch()`.
   - `webSessionOrigins` und `webSessionOauthOrigins` gewähren keine eingebetteten Iframes, Medien, Bilder oder WebSockets – dafür existieren eigene typgebundene Capabilities und Manifest-Felder.
5. **Direkte `fetch()`-Aufrufe aus Plugin-Views sind gesperrt:**
   Die View-CSP setzt `connect-src 'self' <plugin-token-origin>`, und `session.webRequest.onBeforeRequest` prüft jede echte Anfrage. Externe API-Aufrufe gehören über den Broker (`context.network.fetch`).

---

## 2. Schritt-für-Schritt-Migration

### Schritt 1: `permissions` explizit angeben

Ersetze `permissions: ["*"]` durch die minimal tatsächlich genutzten Berechtigungen:

```json
{
  "permissions": ["events", "storage", "ui", "navigation", "player", "network"]
}
```

Unbekannte Berechtigungsnamen werden von der Paketvalidierung abgewiesen. Der Legacy-Eintrag `"http-origin"` innerhalb von `permissions` bleibt als reiner Kompatibilitätsmarker erhalten, ersetzt aber keine Capability wie `external-origin`.

### Schritt 2: Capabilities und Abhängigkeitsketten deklarieren

Prüfe, welche Capabilities dein Plugin wirklich benötigt. Fehlt eine Basis-Capability, wird auch jede darauf aufbauende Capability verweigert:

- `local-assets` → benötigt `http-origin`
- `external-origin` → benötigt `http-origin`
- `youtube-iframe` → benötigt `external-origin` (`http-origin` → `external-origin`)
- `youtube-api` → benötigt `youtube-iframe`
- `youtube-media` → benötigt `youtube-iframe` (nicht automatisch enthalten!)
- `media-controls` → benötigt Permission `media-control`
- `web-session-media`, `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin` → benötigen `web-session`

### Schritt 3: Externe API-Origins in `externalOrigins` deklarieren

Benötigt dein Plugin externe HTTPS-APIs über `context.network.fetch`, deklariere diese zusammen mit `external-origin` (oder mit `network`):

- ausschließlich exakte `https://`-Origins (`https://api.example.com` oder `https://host:8443`),
- keine Pfade, Query-Strings, Fragmente, Zugangsdaten, Unterstriche oder Host-Wildcards (`*`),
- maximal **32** Einträge,
- nur gültig zusammen mit `external-origin`, `youtube-iframe` oder `youtube-api` (oder für `context.network.fetch` mit `network` + `externalOrigins`).

Die Liste wird niemals zur Laufzeit aus URL-Aufrufen erweitert.

### Schritt 4: Direkte `fetch()`-Aufrufe durch `context.network.fetch` ersetzen

Da die CSP der isolierten `WebContentsView` externe Ziele in `connect-src` blockiert und Main-Plugins keinen direkten Zugriff auf `http`/`https`/`net`/`dns` erhalten, müssen API-Anfragen über den Broker laufen:

```javascript
async function loadCatalog(context) {
  const response = await context.network.fetch({
    url: "https://api.example.com/v1/stations",
    method: "GET",
    headers: { Accept: "application/json" },
    timeoutMs: 15000
  });

  if (!response?.ok) {
    throw new Error(response?.error?.message || "API-Anfrage fehlgeschlagen");
  }

  return JSON.parse(response.text || "{}");
}
```

Der Broker (`PluginNetworkClient`) entfernt geschützte Header wie `cookie`, `set-cookie` und `host`, prüft Weiterleitungen (maximal 5 Redirects, jeweils gegen die Policy), löst DNS auf, blockiert private/reservierte IP-Bereiche und pinnt die geprüfte Ziel-IP für den Socket.

### Schritt 5: YouTube-Medien mit `youtube-media` explizit freischalten

Verwendet ein YouTube-Embed-Player das dynamische `.googlevideo.com`-CDN, reicht `youtube-iframe` bzw. `youtube-api` nicht mehr aus. Deklariere `youtube-media` ausdrücklich im Manifest:

- **Voraussetzung:** `youtube-iframe` (sowie `http-origin` und `external-origin`),
- **Erlaubter Request-Typ:** ausschließlich `resourceType === "xhr"`,
- **Erlaubte Methoden:** nur `GET`, `HEAD`, `POST`,
- **Erlaubte Hosts & Pfade:** nur Subdomains auf `.googlevideo.com` und ausschließlich Pfade unter `/videoplayback`,
- **Erlaubter Frame-Kontext:** nur echte Electron-Frames unter `https://www.youtube.com/embed/...` (keine allgemeine YouTube-Seite und keine beliebigen Iframes),
- **Nicht erlaubt:** direkte `<video>`/`<audio>`-Elemente (`media-src`), Scripts, Bilder, Iframes oder sonstige Google-Origins gegen `googlevideo.com`,
- **Egress-Pflicht:** `PluginViewHost` lädt Plugin-Views grundsätzlich nur mit aktivem Egress-Profil (`egressRegistry.isEnabled()`, sonst fail-closed); Redirects werden erneut gegen Host/Pfad/Typ geprüft.

### Schritt 6: WebSessions und typgebundene Resource-Origins trennen

Für externe Web-Logins und Web-Player nutzt du eine isolierte `WebSession` (`context.webSession`):

- Jede WebSession erhält eine eigene `persist:`-Partition und eine sandboxed `WebContentsView`. Das Plugin erhält niemals Cookies, Passwörter, Session-Header oder OAuth-Tokens.
- `webSessionOrigins` listet exakte `https://`-Origins für Hauptnavigationen der Session.
- Für eingebettete Subressourcen müssen bei Bedarf zusätzlich typgebundene Listen und Capabilities deklariert werden:
  - `image-origin` + `webSessionImageOrigins` (`https://`)
  - `media-origin` + `webSessionMediaOrigins` (`https://`)
  - `iframe-origin` + `webSessionIframeOrigins` (`https://`)
  - `websocket-origin` + `webSessionWebsocketOrigins` (`wss://`)
  - `oauth-origin` + `webSessionOauthOrigins` (`https://`, ausschließlich Top-Level-Navigationen beim Login; niemals Iframe, Bild, Media, Script oder XHR)
- **Mediensteuerung (`web-session-media`):** Liefert bereinigten Status (`state`, `title`, `artist`, `album`, `artwork`, `duration`, `position`, `volume`, `audible`) und unterstützt derzeit `play`, `pause` und `stop` (`seek` und `setVolume` liefern aktuell `COMMAND_ARGUMENTS_UNSPECIFIED`).
- **Ehrliche Egress-/DNS-Grenzen:** Sowohl im opt-in Egress-Pfad als auch im Normalbetrieb gelten diese strikten typgebundenen Origin-Listen. Im Normalbetrieb ohne aktiven Egress-Proxy prüft die Top-Level-Navigation DNS vor dem Laden gegen private/reservierte Adressen; Subressourcen innerhalb einer WebSession haben ohne Egress-Proxy jedoch **kein** IP-Pinning. Siehe [`WebSession-Egress.md`](../WebSession-Egress.md).

### Schritt 7: Updates, Benutzerzustimmung und Rechteentzug behandeln

Änderungen an `permissions`, `capabilities`, `webSessionOrigins` oder `externalOrigins` verändern den Plugin-Fingerprint. Bei einem Plugin-Update erkennt `UpdateManifest.diffPermissions(...)` neu hinzugekommene Rechte und verlangt eine ausdrückliche Bestätigung (`approvedPermissions`, `approvedCapabilities`, `approvedWebSessionOrigins`, `approvedExternalOrigins`), bevor installiert wird.

Bei einem Rechteentzug (`plugins:revoke-permissions`) oder Policy-Wechsel:

- beendet `PluginIsolationManager.registerPluginPolicy(...)` aktive WebSessions fail-closed (`POLICY_CHANGED`),
- werden Broker-Abonnements, Provider und Token-HTTP-Bindungen abgeräumt bzw. neu aufgebaut,
- schlagen nachfolgende API-Aufrufe ohne Recht deterministisch mit `PERMISSION_DENIED` oder `CAPABILITY_DENIED` fehl.

### Schritt 8: Isolationsgrenzen realistisch berücksichtigen

- **Renderer-Plugins:** Isoliert in eigener `WebContentsView` (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, eigene Origin `webradio-plugin://...`, eigener Token-Asset-Pfad `/plugins/<token>/...`).
- **Main-Plugins (Windows):** Laufen über den nativen Launcher im AppContainer mit Low Integrity (`S-1-16-4096`), Job Object und ohne Netzwerk-Capability; die Token-Probe (`scripts/tests/electron-main-sandbox-probe.test.js`) belegt `AppContainer=1`, Package-SID, `InJob=1`, `RestrictedSidCount=0`. Auf Linux/macOS ist keine OS-Sandbox implementiert; der Start bricht dort fail-closed ab. Ein vm-/Chromium-Ausbruch innerhalb des AppContainers bleibt ein Restrisiko.
- **Identität:** Wird immer serverseitig im Core aus `webContentsId` bzw. Host-Token ermittelt; ein `pluginId`-Parameter vom Plugin wird niemals als Identitätsbeweis akzeptiert.

---

## 3. Prüftabelle: Vorher vs. Beta.2

| Bereich / Muster | Bisher (Legacy) | Ab Beta.2 (veröffentlicht) | Benutzerzustimmung nötig? |
|---|---|---|---|
| Berechtigungen | `permissions: ["*"]` gewährte pauschal alles | Nur harmlose Basisrechte für externe Plugins; sensitive Rechte (`player`, `media-control`, `settings`, `network`, `history`, `external-links`) zurückgehalten | Ja, bei `*`-Freigabe (`plugins:grant-permissions`) oder neu hinzugefügten Rechten beim Update |
| Externe API-Requests | Direkter `fetch()` im Renderer oder `https` in Main | CSP & `vm`-Loader blockieren; Nutzung von `context.network.fetch` + `external-origin`/`network` + exakte `externalOrigins` | Ja, wenn neue `externalOrigins`, `capabilities` oder `network` im Update hinzukommen |
| YouTube-Playback | `youtube-iframe` reichte faktisch aus | `youtube-iframe` + explizites `youtube-media` (nur XHR `/videoplayback` auf `.googlevideo.com` aus `/embed/`-Frame) | Ja, wenn `youtube-media` per Update neu angefordert wird (`approvedCapabilities`) |
| WebSession & OAuth | Breite Origin-/Subressourcen-Freigabe | `web-session` + `webSessionOrigins`; OAuth in `webSessionOauthOrigins` + `oauth-origin` (nur Top-Level-Navigation); Medien/Bilder/Iframes/WS getrennt typgebunden | Ja, bei neu hinzugefügten `capabilities` oder `webSessionOrigins` im Update |
| Rechteentzug | Teilweise erst nach Neustart wirksam | Rescan baut Policy neu auf; `POLICY_CHANGED` beendet betroffene WebSessions fail-closed; Broker prüft bei jedem Aufruf und nach Async-Handlern erneut | – (Benutzerhandlung in den Einstellungen) |
| DRM (`encrypted-media`) | Teilweise unklarer Status | Bekannte Capability, aber `available: false` (nie gewährt); Plugin muss sich mit `context.capabilities.has("encrypted-media")` sauber deaktivieren | Nein (wird nie gewährt) |

---

## 4. Vollständige Manifest-Beispiele

Die folgenden Beispiele sind gegen `PluginPermissions`, `CapabilityRegistry`, `PluginOrigins` und `PluginWebSessionManager.validateManifest` gültig und enthalten ausschließlich tatsächlich benötigte Rechte.

### Beispiel A: YouTube- & API-Plugin (`externalOrigins` + `youtube-media`)

```json
{
  "id": "example-youtube-api-plugin",
  "name": "Example YouTube & API Plugin",
  "version": "1.0.0",
  "description": "Sucht Metadaten über den Broker und spielt YouTube-Embeds ab.",
  "main": "index.js",
  "renderer": "renderer.js",
  "permissions": [
    "events",
    "storage",
    "ui",
    "navigation",
    "player"
  ],
  "capabilities": [
    "http-origin",
    "local-assets",
    "external-origin",
    "youtube-iframe",
    "youtube-api",
    "youtube-media",
    "player"
  ],
  "externalOrigins": [
    "https://api.example.com"
  ]
}
```

Hinweise zu Beispiel A:

- `youtube-media` wird explizit zusätzlich zu `youtube-iframe` und `youtube-api` aufgeführt.
- `externalOrigins` enthält ausschließlich die eigene API-Origin `https://api.example.com`, **nicht** YouTube- oder `googlevideo.com`-Domains und **keine** Pfade oder Wildcards.
- `network` ist nicht nötig, wenn API-Aufrufe durch `external-origin` + `externalOrigins` über `context.network.fetch` abgedeckt sind.

### Beispiel B: WebSession-Streaming-Plugin mit OAuth & typgebundenen Subressourcen

```json
{
  "id": "example-websession-streamer",
  "name": "Example WebSession Streamer",
  "version": "1.0.0",
  "description": "Isolierte Streaming-WebSession mit OAuth-Login und Cover-Bildern.",
  "main": "index.js",
  "renderer": "renderer.js",
  "permissions": [
    "events",
    "storage",
    "ui",
    "navigation",
    "player"
  ],
  "capabilities": [
    "http-origin",
    "web-session",
    "web-session-media",
    "oauth-origin",
    "image-origin",
    "media-origin"
  ],
  "webSessionOrigins": [
    "https://player.example.com"
  ],
  "webSessionOauthOrigins": [
    "https://auth.example.com"
  ],
  "webSessionImageOrigins": [
    "https://images.example.com"
  ],
  "webSessionMediaOrigins": [
    "https://stream-media.example.com"
  ]
}
```

Hinweise zu Beispiel B:

- `webSessionOauthOrigins` erlaubt die Anmeldung unter `https://auth.example.com` ausschließlich als Top-Level-Navigation.
- Bilder (`images.example.com`) und Medien (`stream-media.example.com`) sind über `image-origin` bzw. `media-origin` strikt vom OAuth-Origin getrennt.
- Braucht ein Anbieter DRM, prüft das Plugin zusätzlich `context.capabilities.has("encrypted-media")` (bzw. `context.webSession.getCapabilities().encryptedMedia`) und deaktiviert den DRM-Pfad verständlich, solange das Flag `false` liefert.

---

## Weiterführende Dokumente

- [Plugin Manifest](02-Manifest.md)
- [Plugin Context](05-Context.md)
- [Capabilities & Plugin HTTP Environment](13-Capabilities.md)
- [Permissions API](../api-reference/Permissions.md)
- [Plugin-Isolation (Beta.2)](../PLUGIN_ISOLATION.md)
- [WebSession-Egress (Phase 2)](../WebSession-Egress.md)
- [Main-Plugin-Isolation und OS-Sandbox – Phase 4](../Main-Plugin-Isolation.md)
- [Bedrohungsmodell](../THREAT_MODEL.md)
