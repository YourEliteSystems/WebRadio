# Package System

The Package System provides an optional installation and management layer for plugins and themes. It is strictly separated from the runtime discovery and execution system.

**Version:** 2.0  
**Applies to:** WebRadio v1.0.7+

---

# Architecture Principles

The Package System is designed around one fundamental principle:

> **Installation is not Runtime.**

This means:

* Package installation is optional – plugins and themes can still be installed manually
* The runtime discovery works independently of the Package Registry
* `install.json` is for installation metadata only, not required for runtime
* Manually installed extensions are fully functional without a registry entry
* The Package System manages installations; the Plugin/Theme Managers manage execution

---

# Architecture Overview

```text
┌─────────────────────────────────────────────┐
│           INSTALLATION / MANAGEMENT          │
│                                             │
│  PackageSource                              │
│      ↓                                      │
│  PackageManager                             │
│      ↓                                      │
│  PackageDiscovery                           │
│      ↓                                      │
│  PackageValidator                           │
│      ↓                                      │
│  PackageInstaller                           │
│      ↓                                      │
│  FilesPolicy (safe filesystem operations)   │
│      ↓                                      │
│  PackageRegistry                            │
│                                             │
└─────────────────────┬───────────────────────┘
                      │
                      │ Filesystem
                      ▼
              userData/plugins
              userData/themes
                      │
                      │
┌─────────────────────┴───────────────────────┐
│                 RUNTIME                     │
│                                             │
│  PluginLoader / ThemeLoader                  │
│      ↓                                      │
│  Manifest Validation                         │
│      ↓                                      │
│  PluginManager / ThemeManager                │
│      ↓                                      │
│  Runtime                                     │
│                                             │
└─────────────────────────────────────────────┘
```

The only shared boundary between installation and runtime is the installed filesystem and valid package structure.

---

# Installation Phase

## Components

### PackageDiscovery

Inspects packages without installing them.

**API:**

```javascript
const info = await PackageDiscovery.inspect(sourcePath);
// Returns: { id, type, version, manifestPath, installManifestPath, sourcePath, valid }
```

### PackageValidator

Validates packages and manifests.

**API:**

```javascript
await PackageValidator.validate(manifest, type);
await PackageValidator.validateSource(sourcePath);
```

**Validates:**

* Package structure
* Package type
* Manifest fields
* ID, version, name
* Permissions
* Capabilities
* Security constraints (path traversal, absolute paths)

### PackageInstaller

Installs, updates, and removes packages.

**API:**

```javascript
await PackageInstaller.install(sourcePath, type, options);
await PackageInstaller.update(packageId, sourcePath, type, options);
await PackageInstaller.remove(packageId, options);
```

`remove()` deletes package files by default (`deleteFiles: true`). Only an explicit
`deleteFiles: false` keeps them behind, for example during migrations. If recorded
files exist but cannot be removed (locked file, path outside allowed targets), the
uninstall aborts and the registry entry stays intact instead of leaving an
undiscoverable orphan.

**Does NOT:**

* Load or execute plugin code
* Start runtime
* Invoke PluginManager or ThemeManager directly

### FilesPolicy

Centralizes every filesystem decision of the installation layer.

**Responsibilities:**

* Validation of install base directories and allowed install targets
* Safe relative path resolution and Path-Traversal rejection
* Symlink-rejecting recursive copy
* Atomic directory replacement and removal inside allowed targets

The `PackageRegistry` stores metadata only and performs no package file operations itself.

### PackageRegistry

Manages metadata for installed packages.

**Stores:**

* Package ID
* Type
* Version
* Installation path (relative to its install base)
* Install base at installation time (`baseDir`, so uninstall still finds the files
  after the base directory changed)
* Source (local, future: GitHub, HTTP, Store)
* Enabled/disabled state
* Installation/update timestamps

**Does NOT:**

* Serve as runtime discovery source
* Filter which plugins are loaded at runtime

### PackageManager

Orchestrates the installation flow.

**Flow:**

```text
resolve source
    ↓
discovery
    ↓
validation
    ↓
installation
    ↓
registry update
```

**Provides runtime callbacks**, wired by `Application` after initialization. They
trigger only runtime rescans (`PluginManager` enable/disable + reload,
`ThemeManager` disabled-theme list + reload) and contain no package logic. The
reverse direction is bridged in `pluginHandlers`: toggling a package-managed
plugin from the plugin settings updates its `PackageRegistry` entry and emits the
corresponding `package:enabled`/`package:disabled` event, so the installation
status and the runtime state cannot drift apart:

```javascript
PackageManager.setRuntimeCallbacks({
  onPackageInstalled: (package) => { /* notify runtime */ },
  onPackageUpdated: (package) => { /* notify runtime */ },
  onPackageRemoved: (package) => { /* notify runtime */ }
});
```

---

# Runtime Phase

## Components

### PluginLoader

Discovers plugins from the filesystem.

**Discovery sources:**

* `userData/plugins/` – default user plugins
* `<configured-install-base>/plugins/` – packages installed in an alternative
  base registered through `StorageManager`

**Manifest priority:**

1. `plugin.json` – primary plugin manifest
2. `manifest.json` – legacy/generic manifest

Runtime discovery **never reads `install.json`** and does not derive manifest
paths from installation metadata. Missing optional metadata does not affect
discovery. Duplicate plugin IDs are resolved deterministically: the later
configured base wins.

**NO dependency on:** PackageManager, PackageRegistry for discovery

### ThemeLoader

Discovers themes from the filesystem.

**Discovery sources:**

* `userData/themes/` – default user themes
* `<configured-install-base>/themes/` – themes installed in an alternative
  base registered through `StorageManager`
* `app/themes/` – app-bundled themes

**Manifest:** `theme.json` only. Theme discovery never reads `install.json`.

**NO dependency on:** PackageManager, PackageRegistry for discovery

### PluginManager / ThemeManager

Manage runtime lifecycle of plugins and themes.

**Responsibilities:**

* Load plugins/themes discovered by loaders
* Start/stop runtime
* Track runtime state
* Handle plugin configuration

**NO dependency on:** PackageRegistry for discovery

---

# Installation Paths

## User Packages

```text
userData/
├── plugins/
│   └── <plugin-id>/
│       ├── plugin.json (or manifest.json)
│       ├── main.js
│       └── ...
├── themes/
│   └── <theme-id>/
│       ├── theme.json
│       ├── style.css
│       └── ...
└── package-data/
    └── registry.json
```

## Package Targets

```javascript
const PACKAGE_TARGETS = {
  plugin: "plugins",
  theme: "themes"
};
```

The installation target is determined by the package type and cannot be freely specified by the caller.

## Registry Paths

The registry stores paths **relative to the package's installation base** and records that base in `baseDir`:

```json
{
  "id": "com.example.myplugin",
  "type": "plugin",
  "path": "plugins/com.example.myplugin",
  "baseDir": "C:\\Users\\me\\AppData\\Roaming\\webradio",
  "version": "1.2.0"
}
```

The default base is `userData`. A package installed through a configured alternative
`installBaseDir` is stored relative to that base, and the base itself is persisted so
uninstallation still targets the correct files after a later base change.

**NOT allowed:**

* Absolute `path` values (the exception is a legacy/absolute stored path inside a
  known installation base; removal still validates it against that base)
* Paths outside `<base>/plugins/` or `<base>/themes/` for a known base
* Paths in `package-data/`
* App directory paths
* `baseDir` values that the process does not know as an installation base

---

# install.json

The optional `install.json` describes installation metadata.

**Example:**

```json
{
  "schemaVersion": 1,
  "package": {
    "id": "com.example.myplugin",
    "type": "plugin"
  },
  "manifest": "plugin.json",
  "installation": {
    "mode": "managed"
  }
}
```

**Fields:**

* `schemaVersion` – must be `1`
* `package.id` – package identifier
* `package.type` – `"plugin"` or `"theme"`
* `manifest` – filename of the actual manifest
* `installation.mode` – must be `"managed"`

**Runtime behavior:**

* PluginLoader and ThemeLoader **never read `install.json`**; runtime discovery uses
  `plugin.json`/`manifest.json` (plugins) and `theme.json` (themes) exclusively
* Installation metadata therefore cannot influence runtime discovery or execution
* Missing `install.json` does not prevent runtime discovery

---

# Supported Manifests

## Plugin Manifests

* `plugin.json` – primary plugin manifest
* `manifest.json` – generic manifest
* `webradio.json` – generic WebRadio manifest (if `type: "plugin"` or has `main` field)

## Theme Manifests

* `theme.json` – primary theme manifest
* `webradio.json` – generic WebRadio manifest (if `type: "theme"` or has `css` field)

---

# Installation Workflow

```text
Package
    ↓
PackageDiscovery.inspect()
    ↓
PackageValidator.validateSource()
    ↓
PackageValidator.validate(manifest)
    ↓
PackageInstaller.install()
    ↓
Determine target (plugins/ or themes/)
    ↓
Copy files to userData/plugins/<id> or userData/themes/<id>
    ↓
PackageRegistry.addOrUpdate()
    ↓
Emit package:installed event
    ↓
Runtime callback (if registered)
```

**Important:** Installation does **not** automatically start the plugin/theme.

---

# Update Workflow

```text
validate
    ↓
backup existing
    ↓
install new version
    ↓
verify
    ↓
registry update
    ↓
restore backup on failure
```

**Important:** Updates only affect packages recorded as package-managed. Manually copied extensions are not overwritten.

---

# Removal Workflow

```text
Registry lookup
    ↓
Validate recorded path
    ↓
Ensure package-managed installation
    ↓
Remove package-owned files/directory
    ↓
Update/remove registry entry
```

**Important:** Only registry-managed installations are removed. Arbitrary/manual packages are not deleted.

## Local Source Boundary

`package:install` and `package:update` accept a local directory only from an
explicit allowlist: the managed `userData/package-data` tree and the roots of
`LocalSource`. The resolved path must stay inside a root (including realpath
checks against symlink escapes); everything else is rejected with
`PACKAGE_NOT_ALLOWED`. The install base itself is deliberately **not** a source
root. This matters because plugin renderer scripts share the window with the
application. `packageAPI`, `diagnosticsAPI`, `shellAPI`, and integration mutations are
exposed only in the settings window, but the main process independently rejects
privileged calls from every other sender; without both boundaries any readable directory could be
installed as a plugin and its `main.js` executed in the main process.
`setInstallBaseDir()` only changes where packages are installed and never
widens the allowed sources. The active base and every additional base are
persisted in `settings.json` (`packageInstallBase`, `packageInstallBases`) and
loaded again during storage initialization, so plugin/theme discovery and the
installer keep using the same directories after a restart. Missing configured
bases are skipped by discovery rather than recreated at arbitrary paths.

Removal is transactional: the package tree is moved to a base-local
`.package-trash` directory, the registry entry is removed, and the files are
restored if the registry write fails. If a registry entry points at a base that
is no longer configured, removal is refused instead of dropping the entry and
leaving an executable orphan; updates and replace-installs likewise update in
the existing base or fail rather than creating a second copy.

`plugins.json` is written atomically (temp file + rename) and its path is
checked for links/junctions. A corrupt or unreadable file is treated as
fail-safe: only explicitly `enabled: true` entries start; it is never silently
replaced by an all-enabled default. `registry.json` behaves similarly and keeps
a `.corrupt-<timestamp>` copy for diagnosis. A corrupt package registry disables
all plugins for that boot instead of falling back to legacy activation.

The package-data directory also carries a `.initialized` marker. A missing
`registry.json` is only treated as a fresh installation when that marker is
also absent. If the marker exists, the registry is known to have been
initialized before; the package inventory is recovered from the configured
plugin/theme roots with `enabled: false` (fail-closed), so deleting the registry
cannot silently re-enable previously disabled plugins. Fresh installs write the
marker after creating the first registry.

Cross-volume updates use a copy fallback when `rename()` returns `EXDEV`: the
package is copied into a temporary directory on the destination volume, renamed
atomically into place, and only then is the source removed. The existing
backup/rollback sequence is unchanged, so a failed promotion leaves the old
plugin tree restorable.

## Renderer capability limits

Plugin renderer scripts share the main renderer window. Management surfaces
(`packageAPI`, plugin/package toggles, app/plugin updates, `diagnosticsAPI`,
`shellAPI`, integration mutations, and provider registry mutations) are exposed
only to the registered settings window and additionally enforced by the main
process. Normal playback, window controls, and theme selection remain reachable
from the shared renderer because they are part of the application's normal UI
surface. MediaHub OAuth/search, language writes, theme reload/folder opening,
and every package/update surface are settings-only in both the preload and the
main process. Player provider registration and activation are likewise
settings-only; plugins register their own providers through `PluginAPI`, which
binds each provider to `plugin:<id>` ownership. They are **not** isolated per
plugin; complete per-plugin isolation would require separate sandboxed
renderer frames/processes. See the plugin SDK ownership rules for the
trusted-plugin-context model.

---

# Package States vs Runtime States

## Package States (Installation)

* `not-installed`
* `installed`
* `enabled`
* `disabled`
* `update-available`
* `error`

## Runtime States (Execution)

* `discovered`
* `loading`
* `loaded`
* `starting`
* `running`
* `stopping`
* `stopped`
* `error`

These states are **not mixed**. A package can be:

* `installed: true`, `enabled: false`, `running: false`
* `installed: true`, `enabled: true`, `running: false` (during startup)
* `installed: true`, `enabled: true`, `running: true`

---

# Security

## Path Traversal Protection

The system validates all paths to prevent:

* `../` directory traversal
* Absolute paths outside allowed directories
* Symlink escapes
* Arbitrary directory installation

## Allowed Installation Targets

Only `userData/plugins/` and `userData/themes/` are valid installation targets.

**Rejected:**

* App directory paths
* `package-data/` directory
* Arbitrary system paths
* Relative paths with traversal artifacts

## Manifest Path Validation

Manifest fields like `main`, `renderer`, and `css` must be relative paths without traversal.

---

# Installation Scenarios

## Developer Workflow

```text
Plugin develop
    ↓
plugin.json
    ↓
plugins/ (manual or via PackageManager)
    ↓
PluginLoader discovers
    ↓
Runtime
```

## Manual Installation

```text
Plugin download
    ↓
Copy to userData/plugins/
    ↓
PluginLoader discovers
    ↓
Runtime
```

## Package Installation

```text
Package
    ↓
PackageManager
    ↓
Validation
    ↓
Installation
    ↓
Registry
    ↓
userData/plugins/
    ↓
PluginLoader discovers
    ↓
Runtime
```

## Future Store Integration

```text
WebRadio Store
    ↓
Package Source
    ↓
PackageManager
    ↓
Installation
    ↓
userData/plugins/
    ↓
PluginLoader discovers
    ↓
Runtime
```

All paths lead to the same runtime system.

---

# Events

## Package Events

* `package:discover`
* `package:validated`
* `package:installing`
* `package:installed`
* `package:updating`
* `package:updated`
* `package:removing`
* `package:removed`
* `package:enabled`
* `package:disabled`
* `package:error`

## Runtime Events

* `plugin:discovered`
* `plugin:loading`
* `plugin:loaded`
* `plugin:starting`
* `plugin:started`
* `plugin:stopping`
* `plugin:stopped`
* `plugin:error`

Events are **not mixed**. `package:installed` does **not** automatically trigger `plugin:started`.

---

# IPC API

## Package Management

```javascript
window.webRadio.packages.list()
window.webRadio.packages.install(...)
window.webRadio.packages.update(...)
window.webRadio.packages.remove(...)
window.webRadio.packages.enable(...)
window.webRadio.packages.disable(...)
```

## Runtime

```javascript
window.webRadio.plugins.list()
window.webRadio.plugins.get(...)
```

The renderer **never** gets direct filesystem access. All path and manifest validation stays in the main process. Local install/update sources are restricted to the managed package-data tree; arbitrary filesystem paths are rejected with `PACKAGE_NOT_ALLOWED`.

---

# Best Practices

✔ **For Package Developers:**

* Always provide a valid manifest
* Use `install.json` for installation metadata
* Follow package type conventions
* Test installation and removal

✔ **For Plugin/Theme Developers:**

* Your plugin/theme works without `install.json`
* Test manual installation by copying to `userData/plugins/` or `userData/themes/`
* Don't depend on Package Registry for runtime functionality

✔ **For Core Developers:**

* Never make PluginLoader/ThemeLoader depend on PackageRegistry
* Keep installation and runtime strictly separated
* Validate all paths before filesystem operations
* Emit appropriate events for each phase

---

# Future Extensions

The architecture is designed to support:

* Remote sources (GitHub, HTTP, WebRadio Store)
* Package dependencies
* Version constraints
* Rollback functionality
* Update notifications
* Package marketplace integration

All of these can be added without modifying the runtime system.

---

# Related Documentation

* [Architecture Overview](readme.md)
* [PluginManager](07-PluginManager.md)
* [ThemeManager](06-ThemeManager.md)
* [StorageManager](02-StorageManager.md)
* [Plugin SDK](../plugin-sdk/README.md)
* [Theme SDK](../theme-sdk/README.md)
