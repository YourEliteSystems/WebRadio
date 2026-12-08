// ─────────────────────────────────────────────
// Electron
// ─────────────────────────────────────────────

const { app } = require("electron");

// ─────────────────────────────────────────────
// Core
// ─────────────────────────────────────────────

const StorageManager = require("./storage/StorageManager");
const WindowManager = require("./app/WindowManager");

// ─────────────────────────────────────────────
// IPC
// ─────────────────────────────────────────────

const { registerAllIpc } = require("./ipc/registerIpcHandlers");

// ─────────────────────────────────────────────
// Navigation
// ─────────────────────────────────────────────

const NavigationManager = require("./navigation/NavigationManager");
const { CORE_OWNER } = require("./navigation/NavigationRegistry");

// ─────────────────────────────────────────────
// Plugins
// ─────────────────────────────────────────────

const PluginManager = require("./plugins/PluginManager");
const PluginLoader = require("./plugins/PluginLoader");
const PluginPermissions = require("./plugins/PluginPermissions");

// ─────────────────────────────────────────────
// Packages
// ─────────────────────────────────────────────

const PackageManager = require("./packages/PackageManager");
const { PACKAGE_TYPES, resolveRuntimeEnabledAfterPackageAction } = require("./packages/PackageModel");

// ─────────────────────────────────────────────
// Integrations
// ─────────────────────────────────────────────

const IntegrationManager = require("./integrations/IntegrationManager");

// ─────────────────────────────────────────────
// Themes
// ─────────────────────────────────────────────

const ThemeManager = require("./themes/ThemeManager");

// ─────────────────────────────────────────────
// System
// ─────────────────────────────────────────────

const ShortcutManager = require("./ShortcutManager");
const { createTray, destroyTray } = require("./system/tray");
const streamManager = require("./audio/streamManager");

// ─────────────────────────────────────────────
// Localization
// ─────────────────────────────────────────────

const LocalizationService = require("./localization/LocalizationService");

// ─────────────────────────────────────────────
// Updater
// ─────────────────────────────────────────────

const { updateManager } = require("./updates");

// ─────────────────────────────────────────────
// Services
// ─────────────────────────────────────────────

const CredentialManager = require("./services/CredentialManager");
const DiscordRichPresence = require("./services/DiscordRichPresence");

// ─────────────────────────────────────────────
// Player
// ─────────────────────────────────────────────

const playerManager          = require("./player/PlayerManager");
const radioProvider          = require("./player/RadioProvider");
const mediaHubProvider        = require("./player/MediaHubProvider");
const discordPresenceAdapter = require("./player/DiscordPresenceAdapter");
const PluginHttpServer       = require("./plugins/PluginHttpServer");
const PluginWebSessionManager = require("./plugins/PluginWebSessionManager");
const PluginIsolationManager = require("../plugins/isolation/PluginIsolationManager");
const PluginUpdateRuntime = require("./plugins/update/PluginUpdateRuntime");
const { PluginEgressRegistry } = require("../plugins/isolation/PluginEgressRegistry");
const PluginEgressProxySupervisor = require("../plugins/isolation/PluginEgressProxySupervisor");
const { PluginEgressBlackhole } = require("../plugins/isolation/PluginEgressBlackhole");
const { PluginEgressLabRuntime, installEgressLoginHandler } = require("../plugins/isolation/PluginEgressLabRuntime");
const { evaluateEgressLabActivation } = require("../plugins/isolation/PluginEgressLabActivation");

const LogManager = require("./diagnostics/logging/LogManager");
const CrashHandler = require("./diagnostics/CrashHandler");
const CrashReportManager = require("./diagnostics/crash/CrashReportManager");
const HealthCheck = require("./diagnostics/health/HealthCheck");
const MemoryMonitor = require("./diagnostics/memory/MemoryMonitor");
const { DiagnosticsManager, BootupDiagnostics } = require("./diagnostics");
const BootFailureReport = require("./diagnostics/BootFailureReport");

const logger = LogManager.getLogger("Application");

class Application {

    constructor() {

        this.initialized = false;
        this.windowManager = null;

        this._splashManager = null;
        this._splashUnsubscribe = null;

        // Egress Gate. Die Pflicht gilt für jede Plugin-View; die
        // Labor-Aktivierung entscheidet nur über zusätzliche Testziele.
        this.egressActivation = null;
        this.egressRegistry = null;
        this.egressSupervisor = null;
        this.egressBlackhole = null;
        this.egressRuntime = null;
        this.egressLabEnabled = false;

    }

    // ─────────────────────────────────────────
    // Lifecycle
    // ─────────────────────────────────────────

    async start() {

        if (this.initialized) {
            return;
        }

        // Splash zuerst oeffnen, dann die eigentliche Initialisierung.
        // Der temporaere WindowManager haelt das Splash-Fenster, bis der
        // echte WindowManager in initializeWindow() gesetzt wird.
        const splash = this._openSplash();

        try {

            // Auf das echte Lade-Signal des Splash warten (begrenzt), damit
            // der Startbildschirm vor der Schwerinitialisierung sichtbar ist
            // und nicht mitten im Ladevorgang geschlossen wird.
            if (splash && typeof splash.whenLoaded === "function") {
                await splash.whenLoaded();
            }

            await this._initializeCore();

            // Splash erst schliessen, nachdem app-ready gesendet wurde.
            this._closeSplash(700);

        } catch (error) {

            const currentStep = BootupDiagnostics.getCurrent();
            const failedStep = currentStep ? currentStep.name : null;

            // Diagnosebericht vor dem Zustands-Update schreiben, damit der
            // Splash-Renderer beim Abruf bereits Bericht- und Logpfad erhaelt.
            BootFailureReport.create(error, failedStep);

            // Keinen erfolgreichen Start vortaeuschen: den laufenden Schritt
            // als fehlgeschlagen markieren, damit der Splash den Fehler zeigt.
            if (currentStep && currentStep.status === "started") {
                BootupDiagnostics.markFailed(currentStep.name, error);
            }

            logger.error(`WebRadio start failed: ${error.message}`);

            // Splash bleibt mit Fehlerzustand, Bericht- und Logpfad offen,
            // damit der Nutzer die Ursache pruefen kann (Aktionen im Renderer).
            this._detachSplashListener();

            throw error;

        }

    }

    /**
     * Fuehrt die Initialisierungssequenz aus. Wird von start() aufgerufen,
     * damit Splash-Aufbau und Fehlerbehandlung an einer Stelle bleiben.
     */
    async _initializeCore() {

        BootupDiagnostics.markStart("core-init");

        logger.separator();
        logger.info("Starting WebRadio...");
        logger.separator();

        // Egress-Laborprüfung (muss vor anderen Initialisierungen erfolgen)
        BootupDiagnostics.markStart("egress-lab-check");
        await this._checkEgressLabEnvironment();
        BootupDiagnostics.markComplete("egress-lab-check");

        BootupDiagnostics.markStart("storage-init");
        await this.initializeStorage();
        BootupDiagnostics.markComplete("storage-init");

        BootupDiagnostics.markStart("diagnostics-init");
        await this.initializeDiagnostics();
        BootupDiagnostics.markComplete("diagnostics-init");

        // Lokalisierung vor dem ersten Fenster initialisieren: Fenstertitel,
        // Tray und native Benachrichtigungen benötigen die aktive Sprache.
        BootupDiagnostics.markStart("localization-init");
        await this.initializeLocalization();
        BootupDiagnostics.markComplete("localization-init");

        BootupDiagnostics.markStart("window-created");
        await this.initializeWindow();
        BootupDiagnostics.markComplete("window-created");

        BootupDiagnostics.markStart("ipc-init");
        await this.initializeIPC();
        BootupDiagnostics.markComplete("ipc-init");

        BootupDiagnostics.markStart("navigation-init");
        await this.initializeNavigation();
        BootupDiagnostics.markComplete("navigation-init");

        BootupDiagnostics.markStart("packages-init");
        await this.initializePackages();
        BootupDiagnostics.markComplete("packages-init");

        BootupDiagnostics.markStart("plugins-init");
        await this.initializePlugins();
        BootupDiagnostics.markComplete("plugins-init");

        BootupDiagnostics.markStart("plugin-updates-init");
        await this.initializePluginUpdates();
        BootupDiagnostics.markComplete("plugin-updates-init");

        BootupDiagnostics.markStart("player-init");
        await this.initializePlayer();
        BootupDiagnostics.markComplete("player-init");

        BootupDiagnostics.markStart("integrations-init");
        await this.initializeIntegrations();
        BootupDiagnostics.markComplete("integrations-init");

        BootupDiagnostics.markStart("themes-init");
        await this.initializeThemes();
        BootupDiagnostics.markComplete("themes-init");

        BootupDiagnostics.markStart("shortcuts-init");
        await this.initializeShortcuts();
        BootupDiagnostics.markComplete("shortcuts-init");

        BootupDiagnostics.markStart("tray-init");
        await this.initializeTray();
        BootupDiagnostics.markComplete("tray-init");

        BootupDiagnostics.markStart("updater-init");
        await this.initializeUpdater();
        BootupDiagnostics.markComplete("updater-init");

        BootupDiagnostics.markStart("services-init");
        await this.initializeServices();
        BootupDiagnostics.markComplete("services-init");

        BootupDiagnostics.markStart("discord-adapter-init");
        await this.initializeDiscordAdapter();
        BootupDiagnostics.markComplete("discord-adapter-init");

        this.initialized = true;

        BootupDiagnostics.markComplete("core-init");
        BootupDiagnostics.markComplete("app-ready");

        logger.info("WebRadio successfully started.");

    }

    // ─────────────────────────────────────────
    // Localization
    // ─────────────────────────────────────────

    async initializeLocalization() {
        LocalizationService.initialize();
    }

    // ─────────────────────────────────────────
    // Egress Gate Labor
    // ─────────────────────────────────────────

    /**
     * Prüft die Laborumgebung. Die Entscheidung ist unveränderlich und wird
     * ausschließlich hier getroffen; Registry, Supervisor und ViewHost lesen
     * nur noch das Ergebnis.
     */
    async _checkEgressLabEnvironment() {
        // Die Entscheidung wird genau einmal getroffen. Ein späterer Aufruf
        // (auch mit anderen Umgebungsvariablen) darf sie nicht ändern.
        if (this.egressActivation) return this.egressActivation;
        const activation = evaluateEgressLabActivation({
            env: process.env,
            isPackaged: app.isPackaged,
            appPath: app.getAppPath(),
            defaultApp: process.defaultApp === true
        });
        this.egressActivation = activation;
        this.egressLabEnabled = activation.allowed === true;

        if (!activation.allowed) {
            logger.info(`Egress-Labor nicht aktiviert (${activation.code})`);
            return activation;
        }
        logger.info("Egress-Labor aktiviert (Development-Checkout mit expliziter Bestätigung)");
        return activation;
    }

    /**
     * Startet das Egress-Labor: ausschließlich Test-Plugin, echter Proxy,
     * sichtbarer Fortschritt und fail-closed bei jedem Fehler.
     */
    async _initializeEgressLab() {
        if (!this.egressLabEnabled || !this.egressActivation?.allowed) {
            return;
        }

        this.egressBlackhole = new PluginEgressBlackhole({ logger });
        this.egressSupervisor = new PluginEgressProxySupervisor(null);
        this.egressRegistry = new PluginEgressRegistry({
            enabled: true,
            labMode: true,
            supervisor: this.egressSupervisor,
            logger
        });
        this.egressSupervisor.setRegistry(this.egressRegistry);
        this.egressRuntime = new PluginEgressLabRuntime({
            activation: this.egressActivation,
            registry: this.egressRegistry,
            supervisor: this.egressSupervisor,
            blackhole: this.egressBlackhole,
            pluginHttpServer: PluginHttpServer,
            isolationManager: PluginIsolationManager,
            pluginManager: PluginManager,
            windowManager: this.windowManager,
            bootup: BootupDiagnostics,
            logger,
            appModule: app
        });

        try {
            // Eine gemeinsame Sequenz für Application und Harness: Blackhole
            // und Proxy vor PluginHttpServer und Plugin-Views, danach nur das
            // Fixture-Plugin, Assets und Sicherheitstests.
            await this.egressRuntime.startFull();
            // Phase 2: WebSessions im Labor an dasselbe Egress-Gate binden.
            // Außerhalb des Labors bleibt der bestehende Pfad unverändert.
            PluginWebSessionManager.configureEgress({
                registry: this.egressRegistry,
                labTargetOrigins: this.egressRuntime.targetOrigins
            });
            PluginIsolationManager.attachWindow(this.windowManager);
            logger.info("Egress-Labor vollständig bereit");
        } catch (error) {
            logger.error(`Egress-Labor konnte nicht gestartet werden: ${error.message}`);
            try { await this.egressRuntime.shutdown(); } catch { /* best effort */ }
            // Der Asset-Server wurde in diesem Zweig gestartet; bei einem
            // Fehler darf kein Listener zurückbleiben.
            try { await PluginHttpServer.stop(); } catch { /* best effort */ }
            this.egressRuntime = null;
            throw error;
        }
    }

    /**
     * Startet die verbindliche Egress-Grenze für den Normalbetrieb.
     * Blackhole und Registry sind vor der ersten Plugin-View bereit; jede
     * View erhält anschließend ihr eigenes, authentifiziertes Profil.
     * Schlägt der Start fehl, wird kein direkter Pfad als Ersatz geöffnet.
     */
    async _initializeEgressGate() {
        if (this.egressRegistry) return this.egressRegistry;
        const blackhole = new PluginEgressBlackhole({ logger });
        const started = await blackhole.start();
        const supervisor = new PluginEgressProxySupervisor(null);
        const registry = new PluginEgressRegistry({
            enabled: true,
            labMode: false,
            supervisor,
            blackholePort: started.port,
            logger
        });
        supervisor.setRegistry(registry);
        this.egressBlackhole = blackhole;
        this.egressSupervisor = supervisor;
        this.egressRegistry = registry;
        // Ohne diesen Handler würde Chromium jede externe Anfrage mit 407
        // beantworten; der Handler liefert die profilgebundenen Credentials
        // ausschließlich für die dieser View zugeordnete Session.
        this.uninstallEgressLoginHandler = installEgressLoginHandler(app, registry, { logger });
        PluginWebSessionManager.configureEgress({ registry });
        logger.info("Egress-Gate aktiv: Plugin-Views und WebSessions sind proxygebunden.");
        return registry;
    }

    async _shutdownEgress() {
        const runtime = this.egressRuntime;
        this.egressRuntime = null;
        if (runtime) {
            try { await runtime.shutdown(); } catch (error) {
                logger.warn(`Egress-Runtime-Shutdown fehlgeschlagen: ${error.message}`);
            }
        } else {
            try { await this.egressSupervisor?.shutdown?.(); } catch { /* best effort */ }
            try { await this.egressRegistry?.shutdown?.(); } catch { /* best effort */ }
            try { await this.egressBlackhole?.stop?.(); } catch { /* best effort */ }
        }
        try { this.uninstallEgressLoginHandler?.(); } catch { /* best effort */ }
        this.uninstallEgressLoginHandler = null;
        this.egressRegistry = null;
        this.egressSupervisor = null;
        this.egressBlackhole = null;
        PluginWebSessionManager.disableEgress();
    }

    // ─────────────────────────────────────────
    // Splash Screen
    // ─────────────────────────────────────────

    _openSplash() {

        const manager = new WindowManager(!app.isPackaged);

        const splash = manager.openSplash();
        this._splashManager = manager;

        // Alle BootupDiagnostics-Aenderungen in Echtzeit an den Splash senden.
        this._splashUnsubscribe = BootupDiagnostics.onChange((state) => {
            manager.sendSplashBootupState(state);
        });

        return splash;
    }

    _closeSplash(delay) {

        this._detachSplashListener();

        if (this._splashManager) {
            this._splashManager.closeSplash(delay);
        }

    }

    _detachSplashListener() {

        if (!this._splashUnsubscribe) {
            return;
        }

        this._splashUnsubscribe();
        this._splashUnsubscribe = null;

    }

    /**
     * Gibt Splash-Fenster, Timer und IPC-Handler frei. Muss auch dann
     * funktionieren, wenn start() nie abgeschlossen wurde.
     */
    _disposeSplash() {

        this._detachSplashListener();

        const manager = this._splashManager;

        this._splashManager = null;

        if (manager && typeof manager.disposeSplash === "function") {
            manager.disposeSplash();
        }

    }

    async shutdown() {

        // Vorzeitiges Beenden: Splash-Ressourcen unabhaengig vom
        // Initialisierungsstand freigeben.
        this._disposeSplash();

        // Ein fehlgeschlagener Laborstart darf keinen Proxy oder Blackhole
        // zurücklassen, auch wenn initialized nie gesetzt wurde.
        if (this.egressRuntime || this.egressRegistry || this.egressSupervisor || this.egressBlackhole) {
            await this._shutdownEgress();
        }

        if (!this.initialized) {
            return;
        }

        logger.separator();
        logger.info("Stopping WebRadio...");
        logger.separator();

        DiagnosticsManager.stop();
        MemoryMonitor.shutdown();
        HealthCheck.shutdown();
        CrashReportManager.shutdown();
        CrashHandler.shutdown();
        updateManager.dispose();
        // Aktiven FFmpeg-/Stream-Prozess stoppen, damit beim App-Exit
        // kein verwaister ffmpeg-Prozess weiterläuft (Regression: fehlte
        // nach der Refaktorierung auf Application.shutdown()).
        streamManager.stop();
        LogManager.shutdown();
        ShortcutManager.shutdown();
        await this.shutdownDiscordAdapter();
        await this.shutdownServices();
        await this.shutdownPlayer();
        await this.shutdownNavigation();
        await this.shutdownPlugins();
        await this.shutdownPackages();
        await this.shutdownThemes();
        destroyTray();

        this.initialized = false;

        logger.info("WebRadio successfully stopped.");

    }

    // ─────────────────────────────────────────
    // Initialization
    // ─────────────────────────────────────────

    async initializeStorage() {

        StorageManager.initialize();
        
        // CredentialManager initialisieren (benötigt StorageManager Pfade)
        CredentialManager.initialize();

    }

    async initializeWindow() {

        this.windowManager = new WindowManager(
            !app.isPackaged
        );

        this.windowManager.createMainWindow();
        PluginWebSessionManager.setWindowManager(this.windowManager);

    }

    async initializeIPC() {

        registerAllIpc(
            this.windowManager
        );

    }

    async initializePlugins() {
        BootupDiagnostics.markStart("plugins-init");

        logger.info("Initialisiere Plugins...");

        // Im Labor wird der normale Plugin-Bestand weder entdeckt noch
        // gestartet. Der Runtime lädt ausschließlich das Fixture-Plugin.
        if (this.egressLabEnabled) {
            await this._initializeEgressLab();
            BootupDiagnostics.markComplete("plugins-init");
            return;
        }

        // Egress-Grenze vor der ersten Plugin-View aufbauen. Ein Fehler wird
        // protokolliert; die View-Erzeugung bleibt dann fail-closed, statt
        // einen direkten Netzwerkpfad zu öffnen.
        try {
            await this._initializeEgressGate();
        } catch (error) {
            logger.error(`Egress-Gate konnte nicht gestartet werden: ${error.message}`);
        }

        // Isolationsschicht vor dem ersten Plugin-Start konfigurieren. Sie
        // erzeugt pro Renderer-Plugin eine eigene WebContentsView und startet
        // Main-Plugins ausschließlich im Utility-Prozess.
        PluginIsolationManager.initialize({
            windowManager: this.windowManager,
            pluginManager: PluginManager,
            egressRegistry: this.egressRegistry,
            egressSupervisor: this.egressSupervisor
        });

        // 1) Package-Status vor dem ersten Plugin-Start anwenden. Die Registry
        // ist für package-verwaltete Plugins maßgeblich; plugins.json bleibt
        // für manuell abgelegte Legacy-Plugins der Fallback.
        const overrides = new Map();
        let registryCorrupt = false;
        try {
            const registry = PackageManager.registry();
            for (const pkg of PackageManager.listByType(PACKAGE_TYPES.plugin)) {
                if (pkg && typeof pkg.id === "string") {
                    overrides.set(pkg.id, pkg.enabled !== false);
                }
            }
            registryCorrupt = Boolean(registry && typeof registry.isCorrupt === "function" && registry.isCorrupt());
        } catch (err) {
            // An unreadable package state is never a reason to fall back to
            // legacy activation; treat it as corrupt and fail closed below.
            registryCorrupt = true;
            logger.warn(`Package-Status konnte vor dem Plugin-Start nicht geladen werden: ${err.message}`);
        }

        if (registryCorrupt) {
            // This flag is independent of the override map, so a discovery
            // exception cannot accidentally re-enable legacy plugins.
            PluginManager.setFailSafeMode(true);
            logger.warn("Package-Registry ist beschädigt: Plugins werden in diesem Start fail-safe deaktiviert.");
            try {
                for (const plugin of PluginLoader.discoverPlugins()) {
                    const id = plugin.manifest?.id || plugin.id;
                    if (typeof id === "string" && id.length > 0) {
                        overrides.set(id, false);
                    }
                }
            } catch (err) {
                logger.warn(`Plugin-Discovery für Fail-Safe fehlgeschlagen: ${err.message}`);
            }
        }

        // Set overrides unconditionally: even if discovery failed, the map
        // (possibly empty) must not leave the legacy fallback in control.
        PluginManager.setEnabledOverrides(overrides);

        // 2) PluginHttpServer vor dem Plugin-Start hochfahren. Der Main-Plugin-
        //    Handshake ermittelt seine Asset-Basis beim Start; ohne laufenden
        //    Server wäre sie dauerhaft null. Die Registrierung erfolgt in
        //    PluginManager.loadPlugins() jeweils vor dem Runtime-Start.
        await PluginHttpServer.start();

        // 3) PluginManager initialisieren (entdeckt und lädt Plugins)
        await PluginManager.initialize();
        await PluginManager.awaitReady();

        // 4) HTTP-Registrierungen mit dem tatsächlichen Plugin-Status
        //    abgleichen. Die Registrierung ist nicht länger ein einmaliger
        //    Boot-Schritt: PluginManager aktualisiert sie bei Toggle, Rescan,
        //    Installation, Update und Entfernen. Die Entscheidung basiert
        //    ausschließlich auf Manifest/Capabilities – keine Sonderfälle.
        PluginManager.syncHttpRegistrations();

        // 3b) Views erst nach dem HTTP-Serverstart erzeugen: Die Renderer-URL
        //     enthält den serverseitig vergebenen Token.
        PluginIsolationManager.attachWindow(this.windowManager);
        PluginIsolationManager.syncViews([...PluginManager.plugins.values()]);

        for (const [id, plugin] of PluginManager.plugins) {
            const manifest = plugin.manifest || plugin;
            if (!PluginPermissions.usesPluginHttpEnvironment(manifest)) continue;
            const capabilityValidation = PluginPermissions.validateCapabilities(
                manifest.capabilities || [],
                manifest.permissions || []
            );
            logger.info(`Plugin ${id}: Capabilities gewährt: ${capabilityValidation.granted.join(", ")}`);
            if (capabilityValidation.denied.length > 0) {
                const details = capabilityValidation.denied
                    .map((capId) => `${capId} (${capabilityValidation.reasons?.[capId] || "denied"})`)
                    .join(", ");
                logger.warn(`Plugin ${id}: Capabilities abgelehnt: ${details}`);
            }
        }

        BootupDiagnostics.markComplete("plugins-init");

        logger.info("Plugins initialisiert");
    }

    async initializePluginUpdates() {
        // Im Labor läuft kein normaler Plugin-Bestand und damit auch kein
        // Plugin-Update-Dienst.
        if (this.egressLabEnabled) {
            logger.info("Plugin-Updates im Egress-Labor übersprungen");
            return;
        }
        // Der Update-Dienst benötigt den geladenen PluginManager (installierte
        // Manifeste, Aktivierungsstatus) und startet ausschließlich die
        // automatische *Suche* – niemals eine automatische Installation.
        PluginUpdateRuntime.initialize();
    }

    async shutdownPlugins() {
        // PluginUpdateRuntime zuerst stoppen, damit laufende Downloads keine
        // Plugin-Verzeichnisse mehr verändern, während sie entladen werden.
        PluginUpdateRuntime.shutdown();

        // Egress Gate im Laborbetrieb zuerst stoppen. Die Runtime blockiert
        // alle Profile und beendet Proxy und Blackhole.
        if (this.egressLabEnabled || this.egressRuntime) {
            await this._shutdownEgress();
            logger.info("Egress Gate heruntergefahren");
        }

        // PluginHttpServer stoppt zuerst – damit Renderer-Skripte nicht mehr
        // verfügbar sind, bevor Plugins selbst beendet werden.
        await PluginHttpServer.stop();

        await PluginManager.shutdown();
        PluginIsolationManager.shutdown();
        PluginWebSessionManager.shutdown();

        logger.info("Plugins heruntergefahren");
    }

    /**
     * Überträgt den deaktivierten Theme-Bestand als reine Ausschlussliste an
     * die Runtime. Die Theme-Discovery liest weiterhin keine install.json.
     * @returns {boolean} true, wenn sich die Ausschlussliste geändert hat
     */
    syncDisabledThemes() {
        try {
            const disabled = PackageManager.list()
                .filter((pkg) => pkg && pkg.type === PACKAGE_TYPES.theme && pkg.enabled === false)
                .map((pkg) => pkg.id);
            return ThemeManager.setDisabledThemes(disabled);
        } catch (err) {
            logger.warn(`Deaktivierte Themes konnten nicht synchronisiert werden: ${err.message}`);
            return false;
        }
    }

    /**
     * Synchronisiert die Runtime nach Änderungen der Installationsverwaltung.
     * Installation bleibt getrennt: der Callback stößt ausschließlich den
     * regulären Rescan der zuständigen Runtime an und enthält keine Paketlogik.
     */
    syncPackageRuntime(pkg, action) {
        if (!pkg || typeof pkg.id !== "string" || pkg.id.length === 0) {
            return;
        }

        try {
            if (pkg.type === PACKAGE_TYPES.plugin) {
                if (action === "removed") {
                    PluginManager.deleteEnabledOverride(pkg.id);
                } else {
                    PluginManager.setEnabledOverride(
                        pkg.id,
                        resolveRuntimeEnabledAfterPackageAction(pkg, action)
                    );
                }
                if (PluginManager.isInitialized()) {
                    // An update is already handled by reloadPlugins(): the
                    // fingerprint changed, so the runtime restarts the plugin.
                    // An explicit toggle here would incorrectly disable it.
                    if (action === "installed") {
                        PluginManager.togglePlugin(pkg.id, pkg.enabled !== false);
                    } else if (action === "enabled") {
                        PluginManager.togglePlugin(pkg.id, true);
                    } else if (action === "disabled" || action === "removed") {
                        PluginManager.togglePlugin(pkg.id, false);
                    }
                    PluginManager.reloadPlugins();
                }
            } else if (pkg.type === PACKAGE_TYPES.theme) {
                const disabledChanged = this.syncDisabledThemes();
                if (ThemeManager.isInitialized() && !disabledChanged) {
                    ThemeManager.reloadThemes();
                }
            }
        } catch (err) {
            logger.warn(
                `Runtime-Sync nach Package-${action} fehlgeschlagen (${pkg.id}): ${err.message}`
            );
        }
    }

    async initializePackages() {
        logger.info("Initialisiere Package-Manager...");

        PackageManager.initialize();
        const configuredInstallBase = StorageManager.getActivePackageInstallBaseDir();
        const defaultInstallBase = PackageManager.getInstallBaseDir();
        try {
            PackageManager.setInstallBaseDir(
                configuredInstallBase || defaultInstallBase,
                { persist: false }
            );
        } catch (err) {
            // A persisted base may have been deleted, replaced by a junction or
            // become inaccessible. Do not brick startup: fall back to the
            // managed default and keep the invalid base out of the active slot.
            logger.warn(`Konfigurierte Installationsbasis unbrauchbar (${configuredInstallBase}): ${err.message}`);
            PackageManager.setInstallBaseDir(defaultInstallBase, { persist: false });
        }

        PackageManager.setRuntimeCallbacks({
            onPackageInstalled: (pkg) => this.syncPackageRuntime(pkg, "installed"),
            onPackageUpdated: (pkg) => this.syncPackageRuntime(pkg, "updated"),
            onPackageRemoved: (pkg) => this.syncPackageRuntime(pkg, "removed"),
            onPackageEnabled: (pkg) => this.syncPackageRuntime(pkg, "enabled"),
            onPackageDisabled: (pkg) => this.syncPackageRuntime(pkg, "disabled")
        });

        this.syncDisabledThemes();

        logger.info("Package-Manager initialisiert");
    }

    async shutdownPackages() {
        PackageManager.shutdown();
        logger.info("Package-Manager heruntergefahren");
    }

    async initializeIntegrations() {

        // Im Labor dürfen keine normalen Integrations-/Main-Plugins starten.
        // IntegrationManager.start würde sonst z. B. das YouTube-Main-Plugin
        // fork en – außerhalb der Fixture-Allowlist.
        if (this.egressLabEnabled) {
            logger.info("Integrationen im Egress-Labor übersprungen");
            return;
        }

        IntegrationManager.initialize();

    }

    async initializeShortcuts() {

        ShortcutManager.initialize(
            this.windowManager.getMainWindow()
        );

    }

    async initializeTray() {

        createTray(

            this.windowManager.getMainWindow(),

            {

                openSettings: () =>
                    this.windowManager.openSettings(),

                checkForUpdates: () =>
                    this.checkForUpdates()

            }

        );

    }

    async initializeUpdater() {
        // Zentrale Update-Logik. Idempotent – initialize() ist ein
        // Singleton-Guard, weitere Aufrufe sind no-op.
        try {
            updateManager.initialize();
        } catch (err) {
            logger.error(`Updater-Initialisierung fehlgeschlagen: ${err.message}`);
        }
    }

    async initializeDiagnostics() {

        LogManager.initialize();

        CrashHandler.initialize();

        CrashReportManager.initialize();

        HealthCheck.initialize();

        MemoryMonitor.initialize(!app.isPackaged);

    }

    async initializeServices() {
        DiscordRichPresence.initialize();
        // DiscordPresenceAdapter wird in initializeDiscordAdapter() initialisiert,
        // nachdem PlayerManager und RadioProvider bereit sind.
    }

    async initializePlayer() {
        // RadioProvider als ersten Core-Provider registrieren
        playerManager.registerProvider("radio", radioProvider);
        radioProvider.activate();
        playerManager.setActiveProvider("radio");

        // MediaHubProvider registrieren (wird aktiv, wenn MediaHub-Plugin startet)
        playerManager.registerProvider("mediahub", mediaHubProvider);

        // MainWindow-Zugriff für den Main→Renderer-Kommando-Kanal
        // ("mediahub:command") bereitstellen. Der Main-Prozess sendet
        // ausschließlich über webContents.send() – kein ipcRenderer.
        if (typeof mediaHubProvider.setWindowManager === "function") {
            mediaHubProvider.setWindowManager(this.windowManager);
        }

        // DiscordPresenceAdapter initialisieren – abonniert ab sofort
        // PlayerState-Änderungen über playerManager.subscribe()
        discordPresenceAdapter.initialize(playerManager, DiscordRichPresence);

        logger.info("Unified Player API initialisiert (RadioProvider aktiv, MediaHubProvider registriert)");
    }

    // Discord-Presence-Adapter wird in initializePlayer() initialisiert.
    // Diese Methode bleibt aus kompatiblen Gründen, ist aber kein no-op mehr.
    async initializeDiscordAdapter() {
        // Initialisierung bereits in initializePlayer() erfolgt.
    }

    async shutdownServices() {
        await DiscordRichPresence.shutdown();
        CredentialManager.shutdown();
    }

    async shutdownPlayer() {
        radioProvider.deactivate();
        await discordPresenceAdapter.shutdown();
        logger.info("Player heruntergefahren");
    }

    async shutdownDiscordAdapter() {
        await discordPresenceAdapter.shutdown();
    }
    
    async checkForUpdates() {
        try {
            return await updateManager.checkForUpdates();
        } catch (err) {
            logger.error(`checkForUpdates: ${err.message}`);
            return { status: "error", error: { code: "INTERNAL", message: err.message } };
        }
    }

    async shutdownTray() {

        destroyTray();

    }

    async shutdownIntegrations() {

        IntegrationManager.shutdown();

    }

    async initializeNavigation() {
        NavigationManager.initialize();

        // Core-Navigation: Radio registrieren
        NavigationManager.registerItem({
            id: "home",
            label: "Radio",
            icon: "radio",
            route: "home",
            order: 10
        }, CORE_OWNER); // unforgeable in-process core ownership
    }

    async shutdownNavigation() {
        NavigationManager.shutdown();
    }

    async initializeThemes() {
        ThemeManager.initialize();

        // Boot-Normalisierung: Eine entfernte, deaktivierte oder defekte
        // Theme-ID darf nicht in settings.json stehen bleiben. Das läuft nach
        // der Plugin-Initialisierung, damit onThemeChange-Hooks bereits
        // registriert sind. Genau ein themechange wird ausgelöst; der
        // themes:changed-Listener in themeHandlers broadcastet den effektiven
        // CSS-Pfad an den Renderer.
        const normalized = ThemeManager.normalizeActiveTheme();
        if (normalized.themeId) {
            try {
                require("./eventBus").emit("themes:changed", {
                    success: true,
                    added: [],
                    removed: [],
                    changed: [normalized.themeId],
                    unchanged: [],
                    disabled: [],
                    errors: []
                });
            } catch (err) {
                logger.warn(`Theme-Boot-Broadcast fehlgeschlagen: ${err.message}`);
            }
        }
    }

    async shutdownWindow() {

        //if (this.windowManager?.shutdown) {
        //    this.windowManager.shutdown();
        //}

    }

    async shutdownDiagnostics() {

        if (HealthCheck.shutdown) {
            HealthCheck.shutdown();
        }

        if (CrashReportManager.shutdown) {
            CrashReportManager.shutdown();
        }

        if (CrashHandler.shutdown) {
            CrashHandler.shutdown();
        }

        if (LogManager.shutdown) {
            LogManager.shutdown();
        }

    }

    async shutdownThemes() {

        ThemeManager.shutdown();

    }

}

module.exports = new Application();