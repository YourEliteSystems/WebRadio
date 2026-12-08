# Plugin Manifest

Every WebRadio plugin must contain a `manifest.json` file.

The manifest describes your plugin and provides the information required by the PluginManager to discover, validate and load it.

Without a valid manifest, a plugin cannot be loaded.

---

# Purpose

The manifest serves as the identity card of your plugin.

It tells WebRadio:

* What the plugin is called
* Which version it is
* Who created it
* Which file should be executed
* Which WebRadio version it supports
* Additional metadata

---

# Minimal Manifest

The smallest valid manifest looks like this:

```json
{
    "id": "hello-world",
    "name": "Hello World",
    "version": "1.0.0",
    "main": "index.js"
}
```

This is sufficient for a simple plugin.

---

# Complete Example

A more complete manifest might look like this:

```json
{
    "id": "discord-rpc",
    "name": "Discord Rich Presence",
    "version": "1.2.0",
    "author": "Your Name",
    "description": "Displays the current station in Discord.",
    "main": "index.js",
    "homepage": "https://github.com/YourName/DiscordRPC",
    "license": "MIT",
    "keywords": [
        "discord",
        "rpc",
        "music"
    ],
    "engines": {
        "webradio": ">=1.1.0"
    }
}
```

Not every field is required.

---

# Manifest Fields

## id

A unique identifier.

Requirements:

* lowercase letters
* numbers
* hyphens allowed
* must remain stable

Example:

```text
discord-rpc
```

---

## name

Human-readable plugin name.

Example:

```text
Discord Rich Presence
```

---

## version

Plugin version following Semantic Versioning.

Example:

```text
1.0.0
1.2.4
2.0.0
```

---

## author

The plugin author.

Example:

```text
John Doe
```

---

## description

A short description of the plugin.

Keep descriptions concise and informative.

---

## main

The plugin entry point.

Example:

```text
index.js
```

The PluginRuntime loads this file during startup.

---

## homepage

Optional project homepage.

Usually a GitHub repository.

---

## license

The software license.

Examples:

* MIT
* Apache-2.0
* GPL-3.0

---

## keywords

A list of searchable keywords.

Useful for future plugin marketplaces.

---

## engines

Defines compatibility with WebRadio versions.

Example:

```json
{
    "engines": {
        "webradio": ">=1.1.0"
    }
}
```

Future versions of the PluginManager may use this field to prevent incompatible plugins from loading.

---

## renderer

Optional path to a relative renderer script file (e.g., `renderer.js`) loaded inside the plugin's isolated `WebContentsView`. Can also be declared via `ui.entry`. Must stay inside the plugin directory without path traversal or symlinks escaping the plugin root.

---

## permissions

Optional list of explicit core permissions requested by the plugin.

Valid permissions in the current core:

* `events` – subscribe to and emit plugin-namespaced events (`plugin.<id>.*`)
* `storage` – isolated plugin storage (`context.storage`)
* `settings` – read global settings and write only under `plugin.<id>.*`
* `theme` – theme integration metadata
* `ui` – register plugin views and local slots
* `navigation` – read navigation state and register sidebar items/sections (`navigation.register` is also accepted)
* `audio` – audio integration
* `notifications` – notification declaration
* `network` – perform outbound requests via `context.network.fetch` (subject to declared origins/policy)
* `player` – read Unified Player state and register owned player providers
* `media-control` – control playback and read URL-free media state snapshots (requires `media-controls` capability)
* `history` – access history API where exposed
* `external-links` – open approved HTTPS URLs via `context.links.openExternal`

Sensitive permissions (`player`, `media-control`, `settings`, `network`, `history`, `external-links`) require explicit user consent when withheld (for example via legacy wildcards). Unknown permissions are rejected by package validation. For plugins outside the bundled `plugins/` directory, legacy `permissions: ["*"]` no longer grants those sensitive permissions automatically without user approval; the legacy `http-origin` entry in `permissions` is kept only as a compatibility marker for the local plugin HTTP server. New plugins should always declare only the exact permissions they need.

See [Permissions](../api-reference/Permissions.md) and [Security Migration](15-Security-Migration.md) for details.

---

## capabilities

Optional list of core capabilities the plugin requests. Capabilities are validated and granted by the core; a plugin cannot grant or extend them itself, and unknown capabilities are rejected.

Capabilities are **not** automatically derived from one another unless declared: for example, `youtube-media` requires `youtube-iframe`, but `youtube-iframe` and `youtube-api` never imply `youtube-media` on their own.

```json
{
    "capabilities": ["web-session", "web-session-media"]
}
```

Currently recognized capability IDs: `http-origin`, `local-assets`, `external-origin`, `youtube-iframe`, `youtube-api`, `youtube-media`, `player`, `media-controls`, `web-session`, `web-session-media`, `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin`, and `encrypted-media` (known, always `false` in this build).

See [Capabilities & Plugin HTTP Environment](13-Capabilities.md) and [Security Migration](15-Security-Migration.md) for the full list, prerequisites, and origin rules.

---

## externalOrigins

Optional list of exact external HTTPS origins the plugin needs beyond static capability origins. Only usable together with an origin-capable capability (`external-origin`, `youtube-iframe`, `youtube-api`). `externalOrigins` authorize brokered API calls via `context.network.fetch` (when combined with `external-origin` or `network`); they are **not** automatically promoted to script, frame, image, media, WebSession, or direct renderer `fetch()` permissions in an isolated plugin view. `youtube-media` has no `externalOrigins` escape hatch and is declared separately.

```json
{
    "capabilities": ["external-origin"],
    "externalOrigins": ["https://api.example.com", "https://cdn.example.com"]
}
```

Rules:

* HTTPS only, exact origin (scheme + host + optional port)
* no path, query, fragment, credentials, underscore, or wildcard host
* at most 32 entries
* invalid entries reject the manifest; they never widen access
* the list is part of the fingerprint and of the update consent (`approvedExternalOrigins`): adding an origin requires explicit user approval before installation

---

## ui

Optional declaration of the plugin's UI technology and renderer entry point.

```json
{
    "renderer": "renderer.js",
    "ui": {
        "framework": "react",
        "entry": "renderer.js"
    }
}
```

Rules:

* Supported frameworks: `vanilla` (default) and `react`
* Unknown frameworks are rejected by validation
* `ui.entry` must be a safe relative path inside the plugin directory; it is used as
  the renderer script when `renderer` is absent
* Omitting `ui` keeps the plugin fully backwards compatible; legacy renderer scripts
  are treated as `vanilla`
* The framework selection is part of the plugin fingerprint, so changing it reloads
  the plugin on the next rescan

See [UI Integration](09-UI.md) for the adapter lifecycle and cleanup rules.

---

## webSessionOrigins

Required when a plugin requests `web-session`, `web-session-media` or `encrypted-media`. Lists the exact HTTPS origins the plugin's isolated web session may load.

```json
{
    "capabilities": ["web-session", "web-session-media"],
    "webSessionOrigins": [
        "https://music.youtube.com",
        "https://accounts.google.com"
    ]
}
```

Rules:

* HTTPS only
* exact origin (scheme + host + optional port), no path, query or fragment
* no wildcards, no credentials
* origins are not added at runtime

A manifest that requests a web-session capability without valid origins is rejected during discovery and package validation.

### Typed WebSession Resource Origins

Additional resource types inside an isolated WebSession must be declared in dedicated manifest fields alongside their matching capability. They are **not** inferred from `webSessionOrigins` or from one another:

* `webSessionImageOrigins` (requires `image-origin`) – exact `https://` origins for `image` subresources
* `webSessionMediaOrigins` (requires `media-origin`) – exact `https://` origins for `media` subresources
* `webSessionIframeOrigins` (requires `iframe-origin`) – exact `https://` origins for embedded `subFrame` documents
* `webSessionOauthOrigins` (requires `oauth-origin`) – exact `https://` origins for **top-level navigation only** during OAuth sign-in (never valid for iframes, scripts, images, media, or XHR)
* `webSessionWebsocketOrigins` (requires `websocket-origin`) – exact `wss://` origins for `webSocket` connections

Declaring any of these fields without its corresponding capability rejects the manifest during validation.

---

# localization

Optional. Declares the plugin's own translations as data. WebRadio validates
them and provisions them under `userData/localization/plugins/<plugin-id>/`;
the runtime reads them only from there. Keys resolve as
`plugin.<plugin-id>.*`, and the plugin can access them through
`context.localization` (see [Localization](14-Localization.md)).

```json
{
    "localization": {
        "de-DE": { "settings": { "title": "Einstellungen" } },
        "en-US": { "settings": { "title": "Settings" } }
    }
}
```

Rules:

* supported locales only (`de-DE`, `en-US`)
* nested objects with non-empty string values
* maximum depth 6, maximum 2000 characters per value, maximum 20 locales
* the `plugin.` prefix is reserved for the plugin's own namespace
* translations are never executed as code

---

# update

Optional. Declares where WebRadio can find updates for this plugin.

```json
{
    "update": {
        "manifestUrl": "https://updates.example.com/mediahub/manifest.json",
        "channel": "stable"
    }
}
```

* `manifestUrl` must be HTTPS and point to a version 1 update manifest.
* `channel` is one of `stable`, `beta` or `alpha` and is only a default; users
  can choose a channel in the plugin settings.
* Without `manifestUrl`, the plugin is never checked for updates.

See [Plugin updates](../PLUGIN_UPDATES.md) for the manifest format, signing,
hosting and troubleshooting.

---

# Validation

Before a plugin is registered, the PluginValidator verifies the manifest.

Validation includes:

* Required fields
* JSON syntax
* Version format
* Duplicate IDs
* Entry file
* Compatibility
* Known capabilities and their prerequisites
* `webSessionOrigins` and typed `webSession*Origins` fields for web-session capabilities
* Exact `externalOrigins` syntax and count limits

Plugins with invalid manifests are rejected. Changes to `permissions`, `capabilities`, `webSessionOrigins` or `externalOrigins` change the plugin fingerprint, so a rescan reloads the plugin with the new rights and update installations require explicit user approval for newly added entries. The legacy wildcard `*` is trust-aware: for plugins outside the application bundle it no longer grants `player`, `media-control`, `settings`, `network`, `history` or `external-links` without an explicit user consent (see [Capabilities](13-Capabilities.md#wildcard-compatibility) and [Security Migration](15-Security-Migration.md)).

---

# Best Practices

✔ Use meaningful IDs.

✔ Follow Semantic Versioning.

✔ Keep descriptions short.

✔ Always provide an author.

✔ Update the version for every release.

✔ Do not change the plugin ID after publishing.

---

# Common Mistakes

Typical manifest errors include:

* Missing `id`
* Missing `main`
* Invalid JSON
* Duplicate plugin IDs
* Incorrect version format
* Wrong entry file

These errors are reported by the Diagnostics subsystem.

---

# Future Fields

Future versions of WebRadio may introduce additional manifest fields, including:

* Dependencies
* Optional Dependencies
* Minimum API Version
* Icon
* Screenshots
* Categories
* Repository Information

The manifest format is designed to evolve while remaining backwards compatible whenever possible.

---

# Next Step

Continue with **Project Structure** to learn how a WebRadio plugin should be organized.
