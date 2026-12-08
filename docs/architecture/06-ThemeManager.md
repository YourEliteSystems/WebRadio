# ThemeManager

The `ThemeManager` is responsible for discovering, validating, loading and managing all themes available to WebRadio.

Themes allow users to customize the appearance of the application without modifying the core application.

The ThemeManager provides a centralized interface for theme management and ensures that every theme follows the same loading process.

---

# Responsibilities

The ThemeManager is responsible for:

* Discovering installed themes
* Loading theme manifests
* Validating themes
* Registering themes
* Applying themes
* Managing the active theme
* Providing theme information to the application

The ThemeManager does **not** implement the visual appearance itself.

Its responsibility is limited to theme management.

---

# Architecture

The ThemeManager coordinates several specialized components.

```text
ThemeManager

├── ThemeLoader
├── ThemeValidator
├── ScssCompiler
└── ThemeTokens
```

Each component performs a specific task during the theme lifecycle.

Discovery and stylesheet processing are separate steps:

* `discoverThemeManifests()` reads and validates `theme.json` only. `install.json` is
  never consulted by the runtime.
* `resolveThemeStyles()` resolves a plain CSS entry or compiles a SCSS entry through
  `ScssCompiler`.
* `ThemeTokens` validates token declarations and renders CSS custom properties and
  SCSS variables.

> **Hinweis:** `ThemeRuntime` ist in WebRadio 1.0.8-rc.1 nicht mehr Teil des Theme-Systems. CSS-basierte Themes werden über Theme-Management und Renderer-Anwendung geladen, ohne eine separate Runtime-Komponente.
---

# Theme Lifecycle

Every theme follows the same loading process.

```text
Discover Theme Folder

↓

Read theme.json

↓

Validate Manifest

↓

Register Theme

↓

Theme Available

↓

Apply Theme
```

If validation fails, the theme is skipped and an error is written to the diagnostics log.

---

# Theme Discovery

During application startup, the ThemeLoader scans the configured themes directory.

Each subdirectory represents one theme.

Example:

```text
themes/

├── Default/
│   ├── theme.json
│   ├── variables.css
│   └── preview.png
│
├── Dark/
│   ├── theme.json
│   ├── variables.css
│   └── preview.png
│
└── Light/
```

Only directories containing a valid `theme.json` file are considered themes.

---

# Theme Validation

Before a theme becomes available, it is validated.

Validation includes checks such as:

* Required manifest fields
* Theme identifier
* Theme name
* Version
* CSS file
* Manifest structure

Invalid themes are ignored to prevent runtime errors.

---

# Theme Registration

After successful validation, the ThemeManager registers the theme.

Registered themes become available to the user interface.

The registry acts as the central collection of all installed themes.

---

# Applying Themes

Only one theme can be active at a time.

Changing the active theme updates the application's visual appearance without restarting WebRadio whenever possible.

The ThemeManager coordinates the activation process and ensures that the selected theme is applied consistently.

---

# SCSS Pipeline

Themes may declare `"styles": { "entry": "styles/main.scss" }`. The ThemeLoader
compiles that entry to a single CSS file and hands the resulting path to the
renderer; the renderer never executes SCSS or compiler code.

* Partials and `@use` / `@import` inside the theme directory are supported
* Imports that resolve outside the theme directory are rejected
* Token declarations are emitted as CSS custom properties and made available as SCSS
  variables (`@use "webradio:tokens"`)
* Compiler errors are returned as data; they never throw into the renderer

---

# Caching

The compiled CSS is cached in memory and on disk below
`userData/theme-cache/<source>-<id>/`.

* The cache key includes theme path, entry path, theme version and token hash
* Every loaded SCSS dependency is tracked by path, mtime and size
* A cache entry is reused only while all dependencies are unchanged
* Corrupt metadata is ignored and rebuilt atomically
* A failed compilation never overwrites the last valid CSS output

---

# Development Watch

In development the ThemeLoader watches SCSS/Sass files and `theme.json`. Changes are
debounced and trigger a ThemeManager rescan. Generated CSS, source maps and cache
metadata are ignored, so compilation cannot trigger a reload loop. Watchers are
closed on shutdown and before a new watch cycle starts.

---

# Theme Activation and Disabling

Theme packages can be disabled through the package layer. The installation state
is not read by the theme runtime; `Application` translates it into a plain
exclusion list (`ThemeManager.setDisabledThemes(ids)`) over the runtime callback.
Disabled themes are not registered, not returned by `theme:get`, rejected by
`theme:setActive`, and skipped by fallback selection. Re-enabling a theme reloads
it without a restart. `setDisabledThemes()` only reloads when the list actually
changed.

When the active theme is changed, removed or disabled, `themes:changed` carries
`changed`, `removed` and `disabled` IDs. `themeHandlers` resolves the active theme
again, persists the fallback ID to the settings and broadcasts `theme:changed`,
so the renderer never keeps a link to a deleted stylesheet until restart.

---

# Fallback and Error Handling

A theme that fails validation or has no usable stylesheet is marked as `broken` and
logged. An SCSS failure with a valid local CSS entry is `degraded`: the CSS fallback
is used, but the theme does not count as a healthy active theme. `broken` and
`degraded` themes remain discoverable (so the user can fix or remove them) but are
not selected automatically. The boot normalizer persists a valid fallback and emits
exactly one `themechange`; the next successful compilation clears the error state.

---

# Why a ThemeManager?

Without a dedicated ThemeManager:

* every window would need its own loading logic,
* theme validation would be duplicated,
* switching themes would become inconsistent,
* maintenance would become increasingly difficult.

A centralized ThemeManager ensures a predictable and extensible workflow.

---

# Design Principles

## Centralization

All theme-related operations are performed through the ThemeManager.

---

## Validation First

Every theme is validated before it is registered.

---

## Extensibility

New theme features should be implemented without changing the loading process.

---

## Separation of Responsibilities

Theme discovery, validation, registration and application behavior are handled by separate components.

---

# Best Practices

✔ Always include a valid `theme.json`.

✔ Keep theme assets inside the theme directory.

✔ Validate themes before registration.

✔ Never modify application files directly.

✔ Use CSS variables whenever possible.

✔ Treat themes as independent packages.

---

# Related Documentation

* Architecture
* Application
* StorageManager
* PluginManager
* Theme SDK
* Theme Manifest
* Theme Loader / Theme Validator / Theme Registry
