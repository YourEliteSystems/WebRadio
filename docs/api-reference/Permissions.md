# Permissions

Permissions control access to core SDK services (`events`, `storage`, `settings`, `player`, `network`, etc.). They are distinct from **Capabilities** (such as `http-origin`, `external-origin`, `youtube-iframe`, `youtube-media`, `web-session`), which govern HTTP environments, origin allowlists, and specialized runtimes.

Permissions protect both the user and the WebRadio application by limiting plugin access to sensitive functionality. Plugins should declare only the permissions and capabilities they actually require.

See [Capabilities & Plugin HTTP Environment](../plugin-sdk/13-Capabilities.md) and [Security Migration (Beta.2)](../plugin-sdk/15-Security-Migration.md) for capability and migration details.

---

# Responsibilities

Core permission resolution (`PluginPermissions` and `PluginTrust`) is responsible for:

* Validating requested permissions against `VALID_PERMISSIONS`
* Expanding legacy wildcard declarations (`*`) trust-aware and withholding sensitive rights (`player`, `media-control`, `settings`, `network`, `history`, `external-links`) outside core plugins unless approved by explicit user consent
* Restricting access to protected broker APIs at every call site (`PERMISSION_DENIED`)
* Tracking consent changes in `userData/plugin-consents.json` and update diffs (`approvedPermissions`)

Every plugin should follow the principle of least privilege.

---

# Permission Declaration

Permissions are declared inside the plugin `manifest.json`.

Example:

```json
{
    "permissions": [
        "storage",
        "events",
        "player"
    ]
}
```

Plugins should only request permissions that are necessary. Invalid or unknown permissions are rejected by `PackageValidator`.

---

# Recognized Permissions

`PluginPermissions.VALID_PERMISSIONS` defines the complete set of recognized permissions:

```text
events, storage, settings, theme, ui, navigation, navigation.register,
audio, notifications, network, player, media-control, history, external-links
```

Of these, six permissions are classified as `CONSENT_REQUIRED_PERMISSIONS`:

```text
player, media-control, settings, network, history, external-links
```

- **Explicit declarations:** Explicitly listed permissions remain part of the plugin's resolved manifest; adding new permissions during an update requires user confirmation (`approvedPermissions`).
- **Legacy wildcard (`*`):** Allowed for backwards compatibility, but for third-party / user plugins outside `<appPath>/plugins/`, `player`, `media-control`, `settings`, `network`, `history`, and `external-links` stay withheld (`withheldPermissions`) until granted via `plugins:grant-permissions` in the Settings window. Revoking via `plugins:revoke-permissions` triggers a rescan and reloads the plugin without those rights.
- **Legacy `http-origin` marker in `permissions`:** Accepted solely as a compatibility marker for local HTTP serving; external HTTP(S) access still requires explicit capabilities (`external-origin`) and exact origins (`externalOrigins`).

---

# Inspecting Granted Rights at Runtime

A plugin cannot grant or request permissions for itself at runtime (there is no `context.permissions.request()` API). To inspect granted permissions and capabilities, use the read-only properties on `context`:

### Checking Permissions and Capabilities

```javascript
const hasPlayer = context.plugin.permissions.includes("player");
const hasWebSession = context.capabilities.has("web-session");
const canFetchApi = context.capabilities.isOriginAllowed("https://api.example.com");
```

See [Plugin Context](../plugin-sdk/05-Context.md) for all runtime context members (`context.plugin.permissions` and `context.capabilities.has()` / `getAll()` / `isOriginAllowed()`).

---

## System media controls

The optional `media-control` permission, together with the `media-controls` capability, allows a plugin to read Unified Player state, subscribe to state changes, inspect supported actions, and request `play`, `pause`, `next`, or `previous`. It does not expose Electron objects, IPC, FFmpeg, or audio resources. Missing either declaration denies each media-controls API call. Example:

```json
{
  "permissions": ["media-control"],
  "capabilities": ["media-controls"]
}
```

See [Unified Player](./UnifiedPlayer.md#plugin-media-controls-api) for API methods, unsupported-action behavior, and platform limitations.

## Web sessions

The Web Session API adds **no permission**. It is controlled by the `web-session` and `web-session-media` capabilities plus the `webSessionOrigins` allowlist, because there is no existing permission that semantically covers an isolated browser session, and a broad `network` permission would grant far more than needed. Existing manifests without these capabilities keep their current behavior. Every `context.webSession` call re-checks the capability and origins; the plugin never receives cookies, headers or tokens. See [Capabilities & Plugin HTTP Environment](../plugin-sdk/13-Capabilities.md#web-session).

# Protected APIs

Every broker and core API call enforces its required permission and/or capability at invocation time:

| Service / API | Required Permission / Capability |
|---|---|
| `events.*` | `events` |
| `storage.*` | `storage` |
| `settings.*` | `settings` (writes restricted to `plugin.<id>.*`) |
| `ui.*` | `ui` |
| `navigation.*` | `navigation` (or `navigation.register` for mutations) |
| `player.*` | `player` (+ provider ownership) |
| `mediaControls.*` | `media-control` permission + `media-controls` capability |
| `network.fetch` | `network` permission **or** `external-origin` capability + allowed HTTPS origin |
| `links.openExternal` | `external-links` permission (HTTPS / declared origin only) |
| `history.*` | `history` |
| `httpOrigin.*` / `assets.*` | `http-origin` capability |
| `webSession.*` | `web-session` / `web-session-media` capability + `webSessionOrigins` |
| `localization.*` | no permission required; scoped to `plugin.<id>.*` |

Attempting to access a protected service without the required permission or capability throws `PERMISSION_DENIED` or `CAPABILITY_DENIED`.

---

# Permission Flow

```text
Plugin Starts

↓

Read Manifest

↓

Validate Permissions

↓

Grant Allowed Permissions

↓

Initialize Plugin

↓

Protected APIs Available
```

Permissions are evaluated before the plugin becomes active.

---

# Security

Permissions help protect:

* User privacy
* User data
* Application stability
* Sensitive APIs
* Future extension points

Plugins should never attempt to bypass the permission system.

---

# Error Handling

If a plugin accesses a protected API without permission:

* Access is denied.
* The operation fails.
* The error is logged.
* The plugin continues running when possible.

Permission failures should be handled gracefully.

---

# Best Practices

✔ Request the minimum number of permissions.

✔ Explain why permissions are needed.

✔ Check permissions before performing protected operations.

✔ Handle denied permissions gracefully.

✔ Remove unused permissions from the manifest.

---

# Common Mistakes

Typical mistakes include:

* Requesting every available permission.
* Ignoring denied permissions.
* Assuming permissions are always granted.
* Accessing protected APIs directly.
* Failing silently when permission checks fail.

Plugins should always respect the permission model.

---

# Related APIs

The Permissions service commonly works together with:

* PluginContext
* Storage
* Commands
* Windows
* Notifications
* Application

Permissions define access to public SDK services.

---

# Example

```javascript
if (context.plugin.permissions.includes("player")) {
    const state = await context.player.getState();
    context.logger.info(`Current playback state: ${state?.state || "idle"}`);
}
```

---

# See Also

* [Plugin Context](../plugin-sdk/05-Context.md)
* [Capabilities & Plugin HTTP Environment](../plugin-sdk/13-Capabilities.md)
* [Security Migration (Beta.2)](../plugin-sdk/15-Security-Migration.md)
* [Storage](../plugin-sdk/06-Storage.md)
* [Unified Player](./UnifiedPlayer.md)
