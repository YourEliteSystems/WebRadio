# Plugin Context

When a plugin is enabled, WebRadio passes a **Plugin Context** object to the plugin.

The context provides access to the public Plugin SDK and acts as the primary interface between plugins and the WebRadio Core.

Plugins should always use the provided context instead of accessing internal application components directly.

---

# Purpose

The Plugin Context provides a secure and stable API for plugin developers.

Instead of exposing internal application objects, WebRadio exposes only the functionality intended for public use.

This improves:

* Stability
* Security
* Compatibility
* Maintainability

---

# Receiving the Context

The context is passed to the plugin during initialization.

Example:

```javascript id="q2m6hk"
module.exports = {

    async onEnable(context) {

        this.context = context;

    }

};
```

The context should be stored if it is needed later.

---

# What the Context Provides

In the isolated plugin architecture (Beta.2+), the brokered plugin context exposes:

```text id="te3k6w"
Context

├── plugin          (id, name, version, permissions[], capabilities[])
├── version         (pluginAPI, application)
├── logger          (debug, info, warn, error, fatal)
├── events          (on, once, off, emit)
├── storage         (exists, read, write, delete, get, set, remove, has)
├── settings        (get, set — writes scoped to plugin.<id>.*)
├── ui              (register/registerView/registerReactView/registerSlot, depending on runtime)
├── navigation      (registerSection, registerItem, updateItem, removeItem, removeSection, getTree)
├── httpOrigin      (getUrl, getPluginUrl, getBaseUrl)
├── network         (fetch — brokered HTTP(S) client with origin & DNS/IP-pinning checks)
├── links           (openExternal — HTTPS / declared origin external links)
├── localization    (t, has, getLocale, getAvailableLocales)
├── capabilities    (has, getAll, isOriginAllowed)
├── player          (registerProvider, unregisterProvider, setActiveProvider, getState, subscribe, updateProviderState)
├── mediaControls   (getState, getCapabilities, subscribe, requestAction)
└── webSession      (create, getCapabilities, openLogin, load, getState, command, show, hide, reload, destroy, on*)
```

Exact permissions/capabilities granted to the plugin can be inspected via `context.plugin.permissions` and `context.capabilities.has(id)`.

There is **no** `context.hooks` runtime property (hooks remain declarative lifecycle exports in Main plugins delivered via the host), and there is **no** `context.commands`, `context.notifications`, `context.windows`, or mutable `context.permissions` API.

---

# Network (`context.network.fetch`)

External API and HTTP(S) requests must use the brokered `context.network.fetch(options)` API instead of direct `fetch()` calls inside an isolated plugin view (where `connect-src` CSP and `onBeforeRequest` block unbrokered external targets) or Node HTTP modules (which are blocked in Main plugins).

Requires the `network` permission **or** the `external-origin` capability, plus matching exact HTTPS origins in `externalOrigins` (or static capability origins):

```javascript
const response = await context.network.fetch({
    url: "https://api.example.com/v1/stations",
    method: "GET",
    headers: { Accept: "application/json" }
});

if (response.ok) {
    const data = JSON.parse(response.text);
}
```

The broker strips restricted headers (including `cookie` and `host`), validates redirects, resolves DNS, rejects private/reserved IPs, and pins the verified target IP.

---

# Capabilities & Links & Localization

* `context.capabilities.has(id)` / `context.capabilities.getAll()` / `context.capabilities.isOriginAllowed(origin)` inspect granted capabilities and origins (read-only; a plugin cannot grant itself capabilities).
* `context.links.openExternal(url)` opens external HTTPS links (requires `external-links`).
* `context.localization.t(key, params)` resolves translations provisioned from the plugin manifest (`plugin.<id>.*`).

---

# Storage

Provides access to plugin-specific persistent data.

The plugin-facing Storage API provides synchronous local access backed by broker persistence on an isolated storage file:

Example:

```javascript id="c5t9zf"
if (!context.storage.exists()) {

    context.storage.set("volume", 75);

}

const value = context.storage.get("volume");
```

Each plugin has its own isolated storage area.

---

# Events

Plugins can subscribe to application events.

Example:

```javascript id="s4m8qp"
context.events.on(
    "stationChanged",
    station => {

        context.logger.info(station.name);

    }
);
```

Events allow plugins to react to application activity.

---

# Hooks

Hooks are **not** attached as `context.hooks` at runtime. Supported lifecycle callbacks in Main plugins (such as `onMetadata`, `onStationChange`, `onPlay`, `onStop`, `onVolumeChange`, `onThemeChange`) are subscribed through the `MainPluginHost` / broker lifecycle bridge based on the plugin module exports.

---

# Logger

Plugins should use the provided logger instead of `console.log()`.

Example:

```javascript id="m1n5vb"
context.logger.info(
    "Plugin initialized."
);
```

Using the shared logger ensures consistent diagnostics and log formatting.

---

# Settings

Plugins can read global settings and write only within their own `plugin.<id>.*` namespace through `context.settings` (requires the `settings` permission). Protected core/security settings remain inaccessible.

Example:

```javascript id="n9r4lu"
const volume = context.settings.get("plugin.my-plugin.volume");
```

Settings are managed independently from plugin storage.

---

# Navigation and UI

Plugins may contribute user interface elements through:

* navigation (sidebar sections and items)
* UI registration

These are the current public UI integration points for plugins.

---

# Notifications

`context.notifications` is **not** part of the public plugin-facing context in the current release.

Even though `notifications` remains a recognized permission ID for compatibility, there is no public `context.notifications` API to call.

---

# Best Practices

✔ Use only the public context API.

✔ Store the context if needed.

✔ Avoid accessing internal application objects.

✔ Keep plugins independent from implementation details.

✔ Do not assume future context features already exist.

---

# Design Principles

## Stable Interface

The Plugin Context represents the official public API.

---

## Encapsulation

Internal application components remain hidden.

---

## Extensibility

New APIs can be added without breaking existing plugins.

---

## Isolation

Every plugin receives its own context instance.

---

# Future APIs

Future versions of WebRadio may extend the context with:

* Theme integration APIs
* Background tasks / Scheduler
* Managed core slot bridges for renderer plugins

Existing `network`, `webSession`, `mediaControls`, `links`, and `localization` APIs are already exposed through the isolated broker context above.

These additions will remain backwards compatible whenever possible.

---

# Next Step

Continue with **Storage** to learn how plugins can safely store and retrieve persistent data.
