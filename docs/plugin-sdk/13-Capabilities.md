# Capabilities & Plugin HTTP Environment

This chapter describes the current capability model, how plugin permissions relate to capabilities, and how the plugin HTTP environment is controlled by the core.

It reflects the published Beta.2 capability and isolation model.

---

## Purpose

Capabilities are the core-controlled mechanism that decides what a plugin may do beyond basic permissions.

The critical rule for this release is simple:

- Plugins can **request** capabilities.
- Plugins **cannot grant** capabilities.
- Plugins **cannot extend** the security model.
- Plugins **cannot change** core enforcement.

If a capability is not known to the core, the request is rejected.

---

## Where Capabilities Fit

The overall decision flow is:

```text
Plugin
  ↓
Manifest Capabilities + Permissions
  ↓
Core Validation (PluginPermissions + CapabilityRegistry)
  ↓
Core Security Policy
  ↓
Capability Granted / Denied
  ↓
PluginContext / PluginAPI
  ↓
Controlled Runtime
```

This flow is enforced by the core. It is not optional and it is not reconfigurable by plugins.

---

## Capabilities vs Permissions

These are related but different concepts.

- **Permissions** control access to core services such as events, storage, settings, navigation, UI, player, media controls and notifications.
- **Capabilities** control more specific runtime behavior, especially HTTP-origin behavior and provider-specific access.

A capability may require a permission, but a permission does not automatically grant a capability.

The current explicit permission list is:

```text
events, storage, settings, theme, ui, navigation, navigation.register,
audio, notifications, network, player, media-control, history, external-links
```

### Wildcard compatibility (`*`)

Older manifests may declare `permissions: ["*"]`. The loader expands this shorthand **once** into the explicit list above before the manifest reaches `PluginAPI`, capability checks or the UI. Runtime checks never see or re-evaluate a wildcard. For compatibility, the expansion also adds the internal marker `http-origin`, which preserves the legacy opt-in to the local plugin HTTP environment; it does not grant any external origin.

**The wildcard is no longer a free pass to every permission.** Since Beta.2 the expansion is trust-aware:

| Source | `permissions: ["*"]` result |
|---|---|
| Core plugin inside the application build's `plugins/` directory | full explicit list |
| Any other plugin | harmless baseline (`events`, `storage`, `theme`, `ui`, `navigation`, `audio`, `notifications`, `http-origin`); `player`, `media-control`, `settings`, `network`, `history` and `external-links` stay withheld |

Withheld rights are reported by `plugins:get` (`withheldPermissions`) and can only be released by an explicit user consent stored in `userData/plugin-consents.json`. The settings window grants them through `plugins:grant-permissions`; the main process only accepts rights that this specific plugin actually requested through the wildcard. A plugin can never write its own consent. Revoking uses `plugins:revoke-permissions`; both operations trigger a rescan so the runtime reloads with the new rights.

An explicitly declared `permissions: ["player", "http-origin"]` keeps the same marker. Explicit declarations remain compatible and are shown verbatim by the plugin list; they are not silently reduced. Both forms are accepted by runtime discovery **and** package validation; neither stores a wildcard. The marker is consumed by `usesPluginHttpEnvironment()` and is not a normal permission.

New plugins should declare only the permissions they use. An unknown permission is rejected by package validation; the runtime does not treat it as `*`.

---

## IPC trust levels

IPC authorization is enforced in the main process by the exact `webContents` sender, not by a document URL. Since Beta.2 plugin scripts do not run in the main renderer; each renderer plugin has its own sandboxed `WebContentsView` and reaches core services only through the broker.

| Surface | Main window | Settings window |
|---|---|---|
| Playback/player controls, radio start/stop | yes | no |
| Player provider registration/activation | no | yes |
| Theme list/read and theme selection | yes | yes |
| Theme reload/open folder | no | yes |
| Plugin local asset URLs (core window, read-only) | yes | yes |
| Plugin/package toggles, updates, install/remove | no | yes |
| Localization reads and plugin/theme catalogs | yes | yes |
| Language preference write | no | yes |
| MediaHub OAuth status/sign-in/sign-out/search | no | yes |
| Diagnostics reads and mutations, shell folder open, integration mutations | no | yes |

Renderer-side hiding in `preload.js` is defense in depth; the main process rejects the same calls independently. Plugin views do not receive the core window preload. Their only bridge is `window.webradioPlugin`, whose `plugin:rpc` calls are attributed to the view's WebContents ID by the broker. A plugin cannot use the core window's favorites/history IPC because it has no handle to that window's preload.

### Plugin API enforcement (Beta.2)

Permission checks are executed at the point of access, not only in the manifest:

| API | Required permission / capability |
|---|---|
| `events.on/once/off/emit` | `events` |
| `storage.*` | `storage` |
| `settings.*` | `settings`; writes only in `plugin.<id>.*` |
| `history.get/add` | `history` (legacy `window.pluginAPI` surface) |
| `ui.register/unregister` | `ui` |
| `navigation.*` (including reads) | `navigation` |
| `player.getState/subscribe` | `player` |
| `player.registerProvider/unregisterProvider/setActiveProvider/updateProviderState` | `player` + provider ownership |
| `mediaControls.*` | `media-control` + `media-controls` capability |
| `httpOrigin.*` | `http-origin` capability; `getPluginUrl` accepts only the plugin's own ID |
| `assets.getUrl/getBase` | `http-origin`; identity-derived URL, foreign ID ignored |
| `webSession.*` | `web-session`/`web-session-media` capability + declared HTTPS origins |
| `localization.*` | no extra permission; scoped to `plugin.<id>.*` catalogs |
| `network.fetch` | `network` permission or `external-origin` capability + per-origin policy |
| `links.openExternal` | `external-links` permission; HTTPS (or declared HTTP origin) only |

Violations throw an error with `code: "PERMISSION_DENIED"`, `CAPABILITY_DENIED` or `FOREIGN_PLUGIN_ACCESS`. `setActiveProvider` additionally verifies provider ownership in `PlayerManager`: a plugin cannot activate, replace or stop core or foreign providers.

### Plugin HTTP server identity (Beta.2)

Plugin assets are served under an unguessable, server-generated token path (`/plugins/<token>/…`), not under the plugin ID. The server maps token → plugin ID/root/capabilities internally. Consequences:

- a plugin ID in a URL is no longer an access grant; requesting `/plugins/<id>/…` returns 404;
- `getPluginUrl` returns `null` for unregistered, disabled or removed plugins;
- disable, remove, update and rescan re-register or unregister the plugin, so stale URLs stop working immediately;
- re-registration rotates the token.

Each plugin view origin is additionally bound server-side to exactly one plugin ID. A view presenting a foreign origin for another plugin's token receives `403`. Token paths prevent blind enumeration by ID; the view origin binding prevents cross-plugin reads from a compromised view.

### Isolation architecture (implemented in Beta.2)

- Every renderer plugin runs in its own sandboxed `WebContentsView` with a
  per-plugin session, preload, origin and CSP. It shares neither JavaScript nor
  DOM with the core or other plugins.
- Main plugins run in an Electron `utilityProcess` with a restricted CommonJS
  loader. There is no in-process fallback in the real Electron main process;
  if `utilityProcess` is unavailable, startup fails closed.
- Every broker call is attributed using the WebContents ID or the per-fork host
  token. A supplied plugin ID is never used as identity.
- Provider, storage, settings, asset, navigation, UI, event and web-session
  operations are checked against the resolved policy at the access point.
- The plugin HTTP server binds each view origin to one plugin ID and rotates
  tokens on disable/update/rescan.
- Network requests are checked both in the broker client and in the plugin
  session; redirects and DNS/private targets are re-checked.

Residual risks (no full OS sandbox, possible vm escape, same-user file access,
Chromium 0-days) are documented in [`docs/PLUGIN_ISOLATION.md`](../PLUGIN_ISOLATION.md)
and [`docs/THREAT_MODEL.md`](../THREAT_MODEL.md). Documentation must not claim
complete sandboxing for main plugins.

---

## Known Capabilities

The following 16 capabilities are currently defined by `CapabilityRegistry`:

- `http-origin`
- `local-assets`
- `external-origin`
- `youtube-iframe`
- `youtube-api`
- `youtube-media`
- `player`
- `media-controls`
- `web-session`
- `web-session-media`
- `image-origin`
- `media-origin`
- `iframe-origin`
- `websocket-origin`
- `oauth-origin`
- `encrypted-media` (known, `available: false` — never granted by this build)

Unknown capabilities are always rejected during validation and core policy resolution. Note also that capabilities do not auto-grant unrelated capabilities: for example, `youtube-iframe` and `youtube-api` do not imply `youtube-media`, and `web-session` does not imply typed subresource or OAuth origins.

---

### http-origin

Allows a plugin to serve its own resources through the local plugin HTTP server.

This capability is localhost-only.

---

### local-assets

Allows a plugin to access its own local assets through the plugin HTTP environment.

It requires `http-origin`.

Access is restricted to the plugin root.

---

### external-origin

Allows a plugin to request specific external origins.

It requires `http-origin`.

External origins require both the `external-origin` capability and an explicit declaration of the exact HTTPS origins in the new `externalOrigins` manifest field. The declaration is validated against the manifest and is shown in the update approval whenever it changes; it is never inferred from a URL at runtime and cannot be extended by the plugin. A fresh installation grants the declared capability because the manifest is part of the installation the user confirms:

```json
{
  "permissions": ["player", "http-origin"],
  "capabilities": ["external-origin"],
  "externalOrigins": ["https://api.example.com", "https://cdn.example.com"]
}
```

Rules:

- only exact HTTPS origins (no path, query, fragment, credentials or wildcard host);
- at most 32 entries;
- an origin is only usable together with an origin-capable capability (`external-origin`, `youtube-iframe`, `youtube-api`);
- invalid entries reject the manifest instead of widening access.

The list is part of the plugin fingerprint and part of the update consent: an update that adds an origin must be explicitly approved (`approvedExternalOrigins`) before installation. Static capability origins (for example YouTube) are always available on top of the declared list.

**Enforcement scope:** the plugin HTTP server enforces its CORS/origin checks and manifest validation; isolated renderer views enforce their per-plugin CSP and session `onBeforeRequest` policy (origin allowlist, redirects, DNS/private-address checks) on actual requests. API/XHR traffic must use `context.network.fetch`, which applies the policy and the broker audit/rate limit. The view CSP deliberately limits `connect-src` to the plugin's own asset origin, so a direct `window.fetch()` cannot bypass the broker for external APIs. Main plugins use the same broker client with DNS resolution and redirect validation. Media/script/frame origins remain separately allowlisted because radio streams, YouTube and OAuth need those resource types.

---

### youtube-iframe

Allows a plugin to use the YouTube IFrame API.

It requires `external-origin`.

Only explicitly allowed YouTube-related origins are permitted.

---

### youtube-api

Allows a plugin to use the extended YouTube IFrame API.

It requires `youtube-iframe`.

The same allowed-origin rules apply.

### youtube-media

Allows a plugin to load YouTube media from the dynamic `googlevideo.com`
CDN without turning that CDN into a general-purpose network permission.

It requires `youtube-iframe` (and therefore the full
`http-origin -> external-origin -> youtube-iframe` chain).

The capability is **opt-in** and must be declared explicitly in the manifest;
it is not implied by `youtube-iframe` or `youtube-api`. Its runtime rule is
narrower than an origin allowlist:

- only `resourceType === "xhr"`;
- only `GET`, `HEAD` or `POST`;
- only the exact `/videoplayback` path (or a subpath);
- only hosts ending in `.googlevideo.com`, never the bare domain;
- only when the request's real Electron frame URL is
  `https://www.youtube.com/embed/...`; the embed frame itself is restricted
  to `/embed/` paths, not the general YouTube site.

In isolated renderer views (`PluginViewHost`), the view fails closed if no active Egress profile is registered (`!egressRegistry.isEnabled()`), and `PluginViewHost` + `PluginNetworkPolicy` check the request method, host suffix, `/videoplayback` path prefix, and embed frame URL on every request and redirect. When running through the Egress proxy, DNS resolution, private-address rejection, and IP-pinning are enforced on the socket; `PluginNetworkClient` also enforces DNS/private-address rejection and IP-pinning for broker `context.network.fetch` API calls (not stream media). A direct `<video>`, script, image, iframe, or non-`/videoplayback` request to `googlevideo.com` is not allowed by `youtube-media`, and `youtube-media` grants no other Google origin. Adding `youtube-media` in a plugin update requires explicit capability approval (`approvedCapabilities`).

---

### player

Allows a plugin to use the Unified Player API.

No external-origin access is implied by this capability.

---

### media-controls

Allows a plugin to read the current Unified Player state, subscribe to state changes, query supported media actions, and request play/pause/next/previous. It requires the separate `media-control` permission. Both declarations are checked on every API call; missing either one denies access. The API returns controlled state snapshots and structured unsupported/invalid-action errors. It does not expose Electron, IPC, FFmpeg or audio resources. Existing plugins that do not request this capability are unchanged.

Manifest declaration:

```json
{
  "permissions": ["media-control"],
  "capabilities": ["media-controls"]
}
```

See [Unified Player API](../api-reference/UnifiedPlayer.md#plugin-media-controls-api) for methods and platform limits.

---

### web-session

Allows a plugin to create isolated, persistent web sessions for explicitly declared HTTPS origins. A session is an Electron `WebContentsView` with its own `persist:` partition, `contextIsolation`, `sandbox` and no Node integration. The plugin never receives cookies, passwords, session headers or tokens.

The manifest must declare the allowed origins in `webSessionOrigins`:

```json
{
  "capabilities": ["web-session", "web-session-media"],
  "webSessionOrigins": [
    "https://music.youtube.com",
    "https://accounts.google.com"
  ]
}
```

Origin rules (enforced when the plugin is discovered and again for every navigation/load):

- exact HTTPS origins only
- no wildcards, no `http:`, no paths/query/fragments, no credentials
- no origin is added at runtime; a manifest change requires a rescan/reload

The core derives the partition name from plugin and session ID. A caller-supplied `partition` is accepted only if it matches that derived value; plugins should omit it.

`web-session` is capability-only. It does not add a permission, so existing plugins without the capability are unchanged.

Limitations:

- `destroy()` closes the view but keeps the persistent partition, so a provider login survives an app restart. There is no settings UI yet to delete a stored partition separately.
- Real provider logins and playback (for example Google/YouTube Music) were not verified during development; only the session mechanics and their automated tests are covered.
- When running in the default mode without the opt-in Egress lab proxy, top-level navigation resolves DNS and rejects private/reserved IPs, while subresources are still checked strictly against the typed exact-origin sets without subresource IP-pinning. Revoking permissions/capabilities or updating the plugin policy terminates active sessions fail-closed (`POLICY_CHANGED`).

---

### Typed WebSession Resource Capabilities (`image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin`)

All five capabilities require `web-session` and remain denied unless explicitly declared together with their matching manifest origin array:

| Capability | Manifest field | Resource type | Protocol | Notes |
|---|---|---|---|---|
| `image-origin` | `webSessionImageOrigins` | `image` | `https://` | Combined with `webSessionOrigins` only |
| `media-origin` | `webSessionMediaOrigins` | `media` | `https://` | Combined with `webSessionOrigins` only |
| `iframe-origin` | `webSessionIframeOrigins` | `subFrame` | `https://` | Combined with `webSessionOrigins` only |
| `websocket-origin` | `webSessionWebsocketOrigins` | `webSocket` | `wss://` | Restricted to declared WebSocket origins |
| `oauth-origin` | `webSessionOauthOrigins` | `oauth` | `https://` | **Top-level navigation only** (`mainFrame`) |

OAuth origins (`webSessionOauthOrigins`) are strictly isolated: they are excluded from `subFrame`, `image`, `media`, script, and broker API origin sets so a sign-in origin never turns into an embedded frame or XHR escape hatch.

---

### web-session-media

Allows a plugin to read sanitized media state and request standardized media commands for one of its existing sessions. It requires `web-session`; without it the capability is denied.

Implemented commands: `play`, `pause`, `stop`. The reference also names `seek` and `setVolume`, but defines no arguments for them. WebRadio does not invent a payload: these commands currently return `COMMAND_ARGUMENTS_UNSPECIFIED` instead of guessing a target position or volume.

State events are limited to:

```text
state, title, artist, album, artwork, duration, position, volume, audible
```

No cookies, URLs, headers, tokens, storage contents or raw IPC objects are included. Subscriptions deliver an initial snapshot, then changes; duplicate snapshots are suppressed. `destroy`/plugin unload removes listeners and pauses or hides the session.

---

### encrypted-media

Marks an optional DRM/EME requirement. This Electron build ships no usable DRM/CDM support, so the capability is known but never granted.

Declaring it does not invalidate the manifest; a provider that needs DRM must detect that and disable itself:

```javascript
if (!context.capabilities.has("encrypted-media")) {
  // keep the DRM provider disabled and explain why
}
```

`context.webSession.getCapabilities().encryptedMedia` reports the same value (`false`). A future Electron build with DRM support can enable the capability without changing the manifest format.

---

## Capability Requirements

A capability can depend on another capability or permission.

Examples from the current implementation:

- `local-assets` requires `http-origin`
- `external-origin` requires `http-origin`
- `youtube-iframe` requires `external-origin`
- `youtube-api` requires `youtube-iframe`
- `youtube-media` requires `youtube-iframe`
- `web-session-media` requires `web-session`
- `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin` require `web-session`
- `encrypted-media` requires `web-session` and is additionally marked `available: false`

If the required base capability or permission is missing, the capability is denied. A capability marked `available: false` is never granted, regardless of its prerequisites.

---

## Core Enforcement

The core decides:

- whether a capability is known
- whether the required permission/capability is present
- whether a requested origin is allowed for the granted capabilities
- whether capabilities are protected from plugin-side reconfiguration

The current implementation includes protected capabilities. A protected capability cannot be treated as a freely reconfigurable plugin concern. The exact set is defined by the core.

---

## Plugin HTTP Environment

Plugins with `http-origin` do not get unrestricted web access. They get a controlled local HTTP environment.

Current properties:

- The server listens only on `127.0.0.1`.
- The port is dynamically assigned.
- Only registered plugin paths are served.
- Path traversal is blocked. A requested file must stay inside the plugin root.
- CORS is restricted and tied to allowed origins.
- Only `GET` and `HEAD` are allowed.
- Origin validation is performed for plugin resource requests.
- The server is started and stopped by the core lifecycle.

---

### Renderer Script Loading and View CSP

A renderer plugin does **not** load inside the privileged main window (`file://`). Instead, `PluginViewHost` creates a dedicated sandboxed `WebContentsView` with custom origin `webradio-plugin://p-<safe>-<hash>` and loads the plugin's renderer bundle via the local token HTTP server:

```text
http://127.0.0.1:<port>/plugins/<token>/<renderer file>
```

`<token>` is generated server-side per plugin and runtime. The plugin ID itself is no longer a valid path; the former route `/plugins/<pluginId>/…` answers with 404. Main serves renderer scripts only for loaded, enabled plugins, and binds the view's `webradio-plugin://` origin server-side to that plugin ID (`403` for foreign views). The token stays stable across a no-op rescan and is rotated when the plugin path changes or the plugin is unregistered.

Each plugin view receives its own dynamically generated CSP in `PluginViewHost`:

```text
default-src 'none'
script-src 'self' <plugin-token-origin> [youtube-script-origins]
style-src 'self' 'unsafe-inline' <plugin-token-origin> [youtube-style-origins]
img-src 'self' data: blob: <plugin-token-origin> [youtube-image-origins]
media-src 'self' blob: <plugin-token-origin>
font-src 'self' data: <plugin-token-origin> [youtube-font-origins]
connect-src 'self' <plugin-token-origin>
frame-src 'self' <plugin-token-origin> [youtube-frame-origins]
worker-src 'self' blob:
object-src 'none'
base-uri 'none'
form-action 'none'
```

The CSP is generated per plugin view, not for a shared renderer:

- `script-src` contains only the view origin, the plugin's own token server and (with the YouTube capability) exact YouTube script origins. `file:`/`data:` scripts remain excluded.
- `frame-src` contains only the view itself, the own plugin token root and exact YouTube embed origins when `youtube-iframe`/`youtube-api` is granted; arbitrary external API origins and OAuth origins are not iframe permissions.
- `img-src`/`style-src`/`font-src` contain the view origin, own token root and exact YouTube capability origins. `externalOrigins` are **not** automatically subresource permissions; direct renderer access outside the broker is denied.
- `media-src` contains only the view origin, own token root and blob; YouTube media is loaded through the type-bound XHR rule of `youtube-media`, not as a direct media element.
- `connect-src` contains only the view origin and own token root; external API/XHR must use `context.network.fetch` or the dedicated MusicBrainz broker route.
- `object-src 'none'`, `base-uri 'none'` and `form-action 'none'` block plugin-object, base-tag and form injection.
- Direct `fetch()` calls from the view are checked by `session.webRequest.onBeforeRequest`; the CSP is not the only boundary.
- External web content that needs full web behavior belongs in the sandboxed `web-session` WebContentsView, not in the plugin view.

---

### What the Plugin HTTP Environment Is Not

It is **not** a general-purpose proxy.

In particular:

- Plugins cannot open arbitrary external origins by themselves.
- Plugins cannot bypass the capability model.
- Plugins cannot serve files outside their own plugin directory.
- Plugins cannot override core CORS or origin rules.

The core controls which origins are allowed for which capabilities.

---

## Origin Control

Origin control is capability-based.

For capabilities that require explicit origins, the core checks whether the origin is allowed for that capability. If it is not, access is denied.

For localhost-only capabilities, external origins are not allowed.

This means the plugin HTTP environment is intentionally narrow. It is designed for plugin resources and for specific integrations such as MediaHub, not for general web access.

---

## MediaHub as the First Concrete Use Case

MediaHub is the first implemented example of this capability and HTTP model.

It uses:

- the plugin HTTP environment for its own resources
- the appropriate capabilities for YouTube integration
- the Unified Player API to report playback state
- core-controlled origin rules for external YouTube-related requests

MediaHub should be documented as an application of the generic system, not as a special core exception.

---

## Plugin Lifecycle and HTTP Server

The plugin HTTP server is part of the core lifecycle.

- It starts during application initialization.
- It serves only plugins that have been registered for HTTP serving.
- It stops during application shutdown.

Plugins do not own the HTTP server. They only participate in it after the core has granted the relevant capability and registered the plugin path.

---

## Security Boundaries

The capability model supports the following security boundaries in this release:

- controlled API access and per-permission enforcement in the main process
- localhost-only plugin HTTP serving with opaque token paths
- path traversal and link/junction protection
- origin validation for requests served by the plugin HTTP server
- restricted CORS behavior
- capability-based external origin rules and manifest validation
- core-controlled enforcement with no plugin-side override

Implemented in Beta.2: each renderer plugin runs in its own sandboxed `WebContentsView`; main plugins run in a utility process with a restricted loader and Node permission model. Direct view requests are checked by the plugin session; cross-plugin DOM/token reads are blocked by separate origins and session-bound tokens. Residual risks (no full OS sandbox for main plugins, vm escape, Chromium 0-days, logical rather than physical network separation) are documented in `PLUGIN_ISOLATION.md` and `THREAT_MODEL.md`.

---

## What Is Not Implemented Yet

The following remain outside the current published scope:

- Plugin Store
- Theme Store
- Online package sources
- Remote plugin/theme installation from within the app
- Cloud synchronization
- Full OS-level sandboxing for Main utility processes (and default production Egress rollout for all plugin/WebSession subresources)

See also [Security Migration (Beta.2)](15-Security-Migration.md) for concrete migration steps and manifest examples.

Implemented isolation architecture (Beta.2):

- isolated sandboxed `WebContentsView` + minimal preload per renderer plugin;
- separate utility process with an RPC broker for main plugins;
- a broker network client that enforces `externalOrigins` on every main-plugin request;
- asynchronous renderer registration with a host timeout and duplicate-registration guard.

Remaining platform limits: the utility process is not an OS-level sandbox, renderer session checks cannot pin DNS across the full request lifetime, and core-level slot injection is not available (plugin slots render inside the plugin view).

The capability system is the foundation for a future installer/store, but the store itself is not implemented.

---

## Related Documentation

- Plugin SDK
- Plugin API
- Plugin Manifest
- Architecture
- Update Architecture
- Security
