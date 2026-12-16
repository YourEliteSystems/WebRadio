# WebRadio Roadmap

This roadmap outlines the long-term vision and planned development of WebRadio.

It is intended to provide transparency for contributors, users and plugin developers by communicating the current direction of the project.

The roadmap is not a guarantee of future functionality. Priorities may change as the project evolves.

---

# Vision

WebRadio aims to become a modern, extensible and cross-platform desktop radio player built around a stable Plugin SDK and Theme SDK.

The project's primary goals are:

* Excellent developer experience
* High extensibility
* Stable public APIs
* Modern architecture
* Strong documentation
* Long-term maintainability
* Open Source collaboration

---

# Current Status

Current Version

```text
v1.0.8-rc.1
```

Current Release Stage

```text
Release Candidate 1 (RC1)
```

Last Stable Version

```text
v1.0.7
```

Project Status

```text
Active Development
```

The v1.0.8-rc.1 release was published as a GitHub pre-release on 2026-11-12. It is not a stable release.

---

# Current Milestone

## Version 1.0.8 — Release Candidate 1

The v1.0.8 development line contains the following implemented foundations and features:

### Core & Playback

* Unified Player (PlayerManager, Provider system, RadioProvider, MediaHubProvider)
* Plugin System (PluginManager, PluginLoader, PluginRuntime, PluginContext, PluginAPI)
* Capability System (CapabilityRegistry, validation and enforcement)
* Plugin HTTP Environment (core-controlled localhost HTTP server for plugins)
* Theme System (ThemeManager, ThemeLoader, ThemeValidator, built-in and user themes)
* Diagnostics (BootupDiagnostics, crash reports, logging)

### Plugin Security & Isolation

* Sandboxed `WebContentsView` per renderer plugin
* Utility-process host for main-process plugins
* Central identity and capability broker
* Per-plugin Content Security Policy and network-origin policy
* Token/view-origin binding
* Security and Electron integration tests
* Native Windows sandbox host (`WinSandboxHost`) and sandbox launcher integration in the post-RC development line
* Additional Windows sandbox bootstrap, OS-boundary and production egress tests

The native Windows sandbox work was added to `main` after the RC1 release. Its presence in the development branch does not mean it was included in the published RC1 artifacts.

### Localization & Update System

* Localization engine for Core, plugins and themes
* German and English language catalogs with English fallback
* Runtime language switching without restarting the application
* Persisted language selection and system-language option
* Plugin Localization API with plugin-scoped namespaces
* Localized theme metadata (name and description)
* Four distinct release channels: Alpha, Beta, Release Candidate and Stable
* Semantic version comparison including pre-releases
* Plugin update checks with manifest and catalog validation
* SHA-256 integrity checks and signature verification
* Path validation, atomic replacement and rollback handling
* Localized update metadata and update notices

### SDK & Documentation

* Plugin SDK, Theme SDK and API Reference documentation
* Public documentation for plugin isolation, capabilities and security migration
* Threat model and plugin-isolation documentation

Still requiring ongoing work:

* Documentation consistency across all chapters
* More complete examples and practical tutorials
* Continued cross-platform validation of security and plugin isolation

The published RC1 remains a pre-release. Changes committed to `main` after its publication are part of ongoing development and must not automatically be considered part of the RC1 release.

---

# Explicitly Not Implemented

The following features are not part of the current v1.0.8 release line unless explicitly stated above:

* Plugin Store / Marketplace
* Theme Store
* Online package sources
* Remote plugin or theme installation from within the app
* Automatic theme updates
* Cloud synchronization

The plugin update functionality already implemented in the v1.0.8 development line must be distinguished from the broader, generic package-management architecture planned for v1.1.

The Capability System provides the foundation for permission and security overviews. It does not by itself provide a store or remote package installer.

---

# Upcoming Milestones

## v1.1 — Extension & Package Architecture

The focus of v1.1 is to establish a clean, generic foundation for managing plugins and themes without requiring Core changes for individual extensions.

This milestone generalizes package handling across extension types. It is not a repetition of the plugin-specific update checks already present in v1.0.8.

### Plugin & Package Management

* Generic Package Loader
* Package Validator
* Package Registry
* Package Installer
* Local package source
* App-bundled and user-installed packages
* User package directories under the WebRadio user data directory
* Legacy `plugin.json` and `theme.json` compatibility
* Generic install / update / remove lifecycle for packages
* Plugin activation and deactivation
* Plugin version and runtime status
* Package lifecycle events
* Permission enforcement before exposing plugin capabilities
* Consistent package handling for plugins and themes

### Package Updates

* Integrate existing plugin update capabilities into the generic package architecture
* Installed package version information
* Available-version information
* Dedicated package update management
* Foundation for future "Update all" functionality
* Preparation for rollback-safe updates where practical
* Define how theme updates use the same package lifecycle

### Future Package Sources

The architecture should allow additional package sources without changing the Core package system:

* Local source
* GitHub source
* HTTP source
* Future WebRadio package/store source

Remote stores and automatic online package discovery remain future functionality and are not part of the initial v1.1 implementation.

### SDK & Documentation

* Continue stabilizing the public Plugin SDK
* Document package and lifecycle APIs
* Keep Core generic and independent of individual community plugins
* Preserve backward compatibility wherever practical
* Provide practical examples for plugin and theme developers

---

## v1.2

### User Experience

* Improved Settings
* Better Theme Support
* Better Plugin Management
* Performance Improvements

### SDK

* Additional Plugin APIs
* Theme API extensions

---

## v1.3

### Platform

* Linux improvements
* macOS improvements
* Windows improvements

### Features

* Synchronization
* Enhanced Radio Browser
* Metadata improvements

---

# Long-Term Goals

* Stable SDK
* Stable Theme API
* Plugin Marketplace
* Theme Marketplace
* Automatic plugin updates
* Automatic theme updates
* Cloud Synchronization
* Multiple Audio Backends
* Localization
* Accessibility Improvements
* Performance Optimization

---

# Documentation Progress

The following reflects the documented state of the project. Examples and tutorials remain areas for improvement.

```text
README                ██████████ 100%

Architecture          ██████████ 100%

Plugin SDK            ██████████ 100%

Theme SDK             ██████████ 100%

API Reference         ██████████ 100%

Examples              ░░░░░░░░░░   0%

Tutorials             ░░░░░░░░░░   0%
```

---

# Development Principles

WebRadio follows these principles:

* Documentation First
* Stable Public APIs
* Backward Compatibility whenever possible
* Security by Default
* Plugin Isolation
* Theme Isolation
* Clean Architecture
* Open Development

---

# Contributing

Community contributions are always welcome.

Before contributing, please read:

* CONTRIBUTING.md
* CODE_OF_CONDUCT.md
* SECURITY.md

---

# Future Ideas & Waiting List

The following ideas are intentionally kept on the roadmap and are not immediate development tasks.

### Community Extensions

* Further integration of complex third-party/community plugins with the stable Plugin SDK
* Community plugin compatibility testing against the finalized package architecture
* Community theme compatibility testing against the finalized package architecture
* MediaHub-specific customization and hands-on validation (kept on the waiting list; not part of v1.1)

### Platform & Product Ideas

* Mobile Companion App
* Cloud Profiles
* Web Interface
* Integrated Equalizer
* Streaming Tools
* Visualizations
* Community Plugin Marketplace
* Community Theme Marketplace

These ideas are exploratory or waiting-list items and have no immediate release target unless explicitly moved into an upcoming milestone.

---

# Feedback

Suggestions, feature requests and bug reports are welcome through GitHub Issues and Discussions.

The roadmap evolves together with the project and the community.
