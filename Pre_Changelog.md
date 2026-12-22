# Pre_Changelog.md

Dieses Dokument enthält alle Änderungen während der Entwicklung. Für Release-Informationen siehe CHANGELOG.md.

---

## 2026-12-22 – Letzte technische Entscheidungen vor der RC2-Veröffentlichung (Aufgaben A–D, keine Produktänderung)

**Desktop-Branch:** `release/1.0.8-rc.2` bei Code-Commit `eb54033d77460b64fc6f29d2ecf342c475d7a404` (PR #49, unverändert); Doku-Korrektur-Stand `f933214c84300eae6339302e716741b0efcdd1e0`
**Website-Branch:** `fix/integration-db-close` bei `de238238449f1adf3c0c4ee01dbb5261ca30252e` (PR #11, unverändert)

### Änderungen
- Keine Produktcode-, Lockfile-, Datenbank- oder Artefaktänderung; keine Dependency-Updates, kein Merge, kein Tag, kein GitHub-Release, kein Deployment, keine Stable-Freigabe. Artefakte `dist/rc2/` unverändert.
- **Aufgabe A – Electron-Plan:** neues Dokument `docs/releases/1.0.8-rc.2-electron-update-plan.md` mit Ausgangslage 44.4.1, Advisory-Zuordnung (#143/#144/#145/#148), Verfügbarkeit von 44.9.1 und 44.13.3, Chromium-/Node-/V8-/ABI-Vergleich, Breaking Changes, Native Modules, electron-builder, Plugin-/IPC-/Audio-/Sandbox-Auswirkungen, isoliertem Update- und Testplan sowie Abbruchkriterien. Keine Änderung an `package.json` oder `package-lock.json`.
- **Aufgabe B – Read the Docs:** `docs/Readme.md` verlinkt die Roadmap auf `https://github.com/YourEliteSystems/WebRadio/blob/main/ROADMAP.md` statt auf das fehlende `../ROADMAP.md`; `mkdocs.yml` nimmt `releases/1.0.8-rc.2.md` in die Release-Notes-Navigation auf und führt `EgressGate-Phase3-4-Report-Final.md`, `LEGAL_DESKTOP_ACCOUNT_LINKING_REVIEW.md`, `releases/1.0.8-rc.2-acceptance.md`, `releases/1.0.8-rc.2-electron-update-plan.md` und `releases/1.0.8-rc.2-release-path-decision.md` in `not_in_nav`. Lokaler `python -m mkdocs build --strict` grün (0 Warnungen). Read the Docs baute `f933214` erfolgreich (Build `36868847`, 44 s; kombinierter Status `success`).
- **Aufgabe C – Release-Wege:** neues Dokument `docs/releases/1.0.8-rc.2-release-path-decision.md` mit bisherigem Prozess (RC1-Beleg), Vergleich Tag-Workflow-Neubau (Windows + Linux, neue Hashes, sofortiges Pre-Release, fehlende Pflichtangaben im automatischen Release-Notes-Generator, Draft nur über `workflow_dispatch`) gegen Windows-only mit `dist/rc2` (unveränderte Hashes, nur Windows-`rc.yml`, kein Linux-Feed, Tag-Anlage kann Workflow auslösen), Empfehlung und Voraussetzungen.
- **Aufgabe D – CI/RTD:** `docs/releases/1.0.8-rc.2-release-draft.md` (Prüfstatus, CI/RTD-Endstand, Release-Body-Hinweise, Blocker, Empfehlung), `docs/releases/1.0.8-rc.2.md` (CI/macOS und Read the Docs), `docs/releases/1.0.8-rc.2-dependabot-triage.md` (Verweis auf Update-Plan) und `docs/releases/1.0.8-rc.2-acceptance.md` (Abschnitt 26) aktualisiert. PR-Beschreibung #49 mit Nachtrag 6 ergänzt.
- **Status-Sync-Commit (nur Doku):** RTD-Erfolg (Build `36868847`) und CI-Endstand `f933214` (22/23, macOS extern zweimal abgebrochen) nachgetragen; `unstable`-Ursache korrigiert (extern abgebrochener macOS-Check, nicht Read the Docs); Release-Path-Formulierungen zu RC1-Release-Notes-Asset und Linux-Metadaten präzisiert.

### Prüfung
- Electron: npm Registry und GitHub-Releases-API (22.12.2026): 44.9.1 verfügbar (2026-10-20, Zielbranch `44-x-y`, Integrität `sha512-x/tECF…Dmw==`), 44.13.3 verfügbar (2026-12-18, `sha512-VFCku…flNg==`), npm-Tag `44-x-y` = 44.13.3; alle vier Electron-Advisories außerhalb der verwundbaren Bereiche; Electron-Node 24.21.0 → 24.22.0/24.24.0, ABI `modules` 149 unverändert. Keine Exploits/PoCs ausgeführt.
- Native Module/Build: `register-scheme` 1.0.0 (N-API, optional) und `@parcel/watcher` 2.6.0 (über `sass`, N-API) im gepackten `app.asar.unpacked`; `ffmpeg-static` und `native/win-sandbox` ABI-unabhängig; electron-builder 26.15.3 unverändert; keine Codeänderung.
- MkDocs strict: `python -m mkdocs build --strict` lokal Exit 0, keine Warnungen (vorher 2 Warnungen: vier Seiten nicht in `nav`, `Readme.md` → `../ROADMAP.md`).
- CI: `b501668` 23/23 inklusive macOS; `c9c390a` 22/23 (macOS extern abgebrochen); `f933214` 22/23, macOS extern abgebrochen in Versuch 1 (Run `51174122262`, Job `158051335294`, 21:26:40–21:41:41 UTC) und Re-Run (Job `158063020029`, 21:43:15–21:58:17 UTC), jeweils 0 Schritte, Annotation „The job was not acquired by Runner of type hosted even after multiple attempts“. Read the Docs: `failure` bis `c9c390a` (Build `36867395`, 36 s), `success` auf `f933214` (Build `36868847`, 44 s; kombinierter Commit-Status `success`). PR #49 `unstable` wegen extern abgebrochenem macOS-Check. Status-Sync-Commit (nur Doku) startete einen neuen Lauf; Ergebnis im Abschlussbericht.
- Release-Wege: `release.yml` vollständig gelesen, RC1-Release-Assets und Metadaten geprüft (9 Assets, Pre-Release, Zielcommit `9a2a5d3`), lokale `dist/rc2`-Dateien und `rc.yml` gelesen, Release-Notes-Generator für `1.0.8-rc.2` erzeugt (1316 Zeichen; Pflichtangaben fehlen), Workflow-Auslöseverhalten bei Tag-Anlage recherchiert. Kein Tag und kein Workflow ausgelöst.
- Keine Tests außer MkDocs neu ausgeführt; frühere RC2-Testnachweise bleiben gültig.

### Ergebnis
- **Electron:** Mindestziel 44.9.1 bestätigt; 44.13.3 als Testkandidat empfohlen, 44.9.1 als Fallback. Update bleibt offen und braucht separate Freigabe; RC2 weiterhin nicht freigegeben.
- **Read the Docs:** Ursache und minimale Korrektur umgesetzt; lokaler Strict-Build grün; RTD-Build `36868847` auf `f933214` erfolgreich (44 s).
- **Release-Wege:** Windows-only mit `dist/rc2` erhält die geprüften Hashes, hat aber keinen Linux-Feed und braucht Schutz vor ungewollter Tag-Workflow-Auslösung. Tag-Workflow baut Windows + Linux neu, veröffentlicht sofort und braucht vorher korrigierte Release-Notes; Draft nur über `workflow_dispatch` mit `draft=true`.
- **CI:** macOS-Ausfälle auf `eb54033`, `81f808a`, `c9c390a` und `f933214` (Versuch 1 und Re-Run) sind externe Runner-Ausfälle; auf `b501668` 23/23 grün, auf `f933214` 22/23. Read-the-Docs-Fehler war ein Doku-Fehler, kein Produktcodefehler; auf `f933214` behoben (Build `36868847`).
- Kein Merge, kein Tag, kein Release, kein Deployment, keine Stable-Freigabe; Hauptarbeitsordner `Sicherung` unverändert. **Stable 1.0.8: `NICHT FREIGEGEBEN`.**

---

## 2026-12-22 – Dependency-Security-Triage und RC2-Release-Vorbereitung (Aufgabe A/B, keine Produktänderung)

**Desktop-Branch:** `release/1.0.8-rc.2` bei Code-Commit `eb54033d77460b64fc6f29d2ecf342c475d7a404` (PR #49, unverändert); Doku-HEAD vor diesem Eintrag `81f808a70eff00ac64941dcc758a1604b5848a89`
**Website-Branch:** `fix/integration-db-close` bei `de238238449f1adf3c0c4ee01dbb5261ca30252e` (PR #11, unverändert); `master` `058ed9ec46dd570be2b5dc5883f0db3c1865b394`

### Änderungen
- Keine Produktcode-, Lockfile-, Datenbank- oder Artefaktänderung; keine Dependency-Updates, kein Merge, kein Tag, kein GitHub-Release, kein Deployment, keine Stable-Freigabe. Artefakte `dist/rc2/` unverändert.
- **Aufgabe A – Security-Triage:** neues Dokument `docs/releases/1.0.8-rc.2-dependabot-triage.md` mit vollständiger Tabelle aller 50 offenen Dependabot-Alerts (Advisory, Version, Pfad, Scope, Fix, Kategorie, Begründung), Auswertung nach Kategorien, empfohlenen Updates/Gegenmaßnahmen, Bewertung der Dependabot-PRs #41–#45 und offenen Fragen. Getrennter Arbeitsordner `%TEMP%\rc2-triage`.
- **Aufgabe B – Release-Vorbereitung:** neues Dokument `docs/releases/1.0.8-rc.2-release-draft.md` mit Prüfstatus (PR #49, Website PR #11/#12, CI, macOS-Runner, Read-the-Docs, Artefakte/Hashes, `rc.yml`, `SHA256SUMS.txt`), unveröffentlichtem vollständigem GitHub-Release-Entwurf, Blockertabelle, Veröffentlichungsweg und Empfehlung. Getrennter Arbeitsordner `%TEMP%\rc2-release`.
- `docs/releases/1.0.8-rc.2.md`: Bekannte Einschränkungen um Dependency-Advisories, macOS-CI und Read-the-Docs ergänzt.
- `docs/releases/1.0.8-rc.2-acceptance.md`: Abschnitt 25 (Nachtrag 5) mit Ergebnissen beider Aufgaben und aktualisierter Empfehlung; Abschnitt 24.9 mit finalem CI-Ergebnis auf `81f808a` ergänzt.
- `mkdocs.yml`: die zwei neuen internen Release-Dokumente in `not_in_nav` aufgenommen (keine zusätzlichen MkDocs-Warnungen).
- PR-Beschreibung #49: Nachtrag 5 mit Verweis auf Triage, Release-Entwurf und aktualisierter Empfehlung.
- Korrektur-Commit (nur Doku): CI-Abgleich auf `b501668` (23/23 Checks inklusive macOS), Präzisierung von Plattformkontext, `npm audit --omit=dev` und GitHub-Hinweis 50/51 in der Triage.

### Prüfung
- GitHub (22.12.2026, ca. 19:30–20:00 UTC): Dependabot API 50 offene Alerts (3 kritisch, 30 hoch, 13 mittel, 4 niedrig; 48 development, 2 runtime); zusätzlich 22 auto-dismissed, 7 dismissed. `npm audit` (nur lesend): 65 verwundbare Paket-Einträge, `--omit=dev` 3 (`electron-updater`, `semver`, `ws`); 28 Advisories außerhalb der 50 offenen Alerts.
- Triage: 0 × Kategorie 1, 1 × Kategorie 2 (`electron` #148 eMudhra-TLS), 34 × Kategorie 3, 15 × Kategorie 4, 0 × Kategorie 5/6/7. Keine kritische Runtime-Schwachstelle; `ws` #180 nicht erreichbar (`transport: "ipc"`), `semver` #202 nicht erreichbar (nur Einzelversions-APIs in electron-updater). Empfehlung: Electron `>= 44.9.1` vor RC2-Veröffentlichung, sonst nur mit ausdrücklicher Risikoakzeptanz; `ws` 7.5.14 und `semver` 7.8.6 vor Stable.
- Dependabot-PRs #41–#45 offen, nicht gemergt; #41 Electron 45.2.3 `unstable` mit 3 fehlgeschlagenen Checks, #42–#45 mit Fehlschlägen bzw. `mergeable` unbekannt.
- Release-Vorbereitung: PR #49 offen, `mergeable=true`, `unstable` (Read-the-Docs-Status); CI `81f808a`: 22/23 erfolgreich, `build (macos-latest)` extern ohne Runner abgebrochen (Run `51144392983`, 19:21:07 UTC, 0 Schritte); CI `b501668`: 23/23 erfolgreich inklusive macOS (Run `51160448831`, Job `158004030734`, 20:21:23–20:23:25 UTC). Website PR #11 offen, `clean`, 6/6 Checks und Vercel grün; PR #12 nicht Teil von RC2. Kein Tag/Release `v1.0.8-rc.2`.
- Read the Docs: Commit-Status `failure` auf `eb54033`, `81f808a` und `b501668`; `mkdocs --strict` bricht ab (4 Seiten nicht in `nav`, `Readme.md`-Link `../ROADMAP.md` fehlt). Bestehend auf dem PR-Branch, kein Codefehler.
- Artefakte `dist/rc2/` unverändert erneut geprüft: `sha256sum -c SHA256SUMS.txt` OK, SHA-512 des Installers = `rc.yml`, Blockmap v2 6684 Blöcke Summe = 139.821.528, `rc.yml` 364 Bytes, Runtime-Versionen im Asar (`discord-rpc` 4.0.1, `ws` 7.5.13, `electron-updater` 6.8.9, `semver` 7.7.4), beide `NotSigned`.
- Keine Tests neu ausgeführt (nur lesende Prüfung); frühere Testnachweise aus Abschnitt 24 bleiben gültig.

### Ergebnis
- **Security-Triage:** RC2-Vorabveröffentlichung sicherheitsseitig nur bedingt vertretbar; keine kritische Runtime-Lücke, aber hohes Electron-TLS-Advisory. Vor Veröffentlichung Electron-Update `>= 44.9.1` und Neubau empfohlen; ohne Update nur bei ausdrücklicher Risikoakzeptanz. Stable nicht freigegeben.
- **Release-Vorbereitung:** Entwurf vollständig, nicht veröffentlicht. Veröffentlichung im aktuellen Stand nicht freigegeben (blockiert bis Entscheidung zu Electron und Artefaktweg). Danach unsignierte GitHub-Vorabversion mit dokumentierten Einschränkungen vertretbar; keine Rechts-/Sicherheits-/Produktionsfreigabe. Stable 1.0.8 nicht freigegeben.
- Kein Merge, kein Tag, kein GitHub-Release, kein Deployment, keine Dependency-Updates; Hauptarbeitsordner `Sicherung` (`feature/theme-css-animation-api`, 221 Einträge) unverändert.

---

## 2026-12-22 – Abschließende Release-Abnahme RC2 (Audit, keine Produktänderung)

**Desktop-Branch:** `release/1.0.8-rc.2` bei `eb54033d77460b64fc6f29d2ecf342c475d7a404` (PR #49, unverändert)
**Website-Branch:** `fix/integration-db-close` bei `de238238449f1adf3c0c4ee01dbb5261ca30252e` (PR #11, unverändert); `master` `058ed9ec46dd570be2b5dc5883f0db3c1865b394`

### Änderungen
- Keine Produktcode-, Datenbank- oder Artefaktänderung, kein Neubau.
- Doku-Commits auf PR #49: `6f78d2b`, `276fb97` und der abschließende Korrektur-Commit (nur `docs/releases/1.0.8-rc.2-acceptance.md` und `Pre_Changelog.md`; Hash im Abschlussbericht). Details: Abschnitt 24.
- `docs/releases/1.0.8-rc.2-acceptance.md`: neuer Abschnitt 24 (abschließende Release-Abnahme: Repo-/PR-Status, CI, vollständige Prüfnachweise, finale Artefaktdaten, Sicherheits-/Datenschutzbewertung, Blockaden, Empfehlung RC2/Stable) sowie Konsistenzhinweise in den Abschnitten 5, 12, 13, 14, 16, 17, 18, 19 und 20.
- PR-Beschreibung #49: veraltete Zwischenbuild-Artefaktwerte durch finale Werte ersetzt; Nachträge 3 und 4 ergänzt.

### Prüfung
- GitHub-Status (22.12.2026): Desktop PR #49 offen, nicht gemergt, `mergeable=true`, `mergeable_state=unstable`; Code-Stand `eb54033`: 5 Commits, 14 Dateien, +583/−8; mit Doku-Commits `6f78d2b`/`276fb97`: 7 Commits, 14 Dateien, +743/−8; abschließender Doku-Commit nur Doku. Website PR #11 offen, nicht gemergt, `mergeable=true`, `clean`, 6/6 Checks grün; Website PR #12 offen (nicht Teil von RC2, 6/6 Checks grün); Website #1 offen.
- CI Desktop `eb54033`: 23 Check-Läufe, 22 erfolgreich, 1 abgebrochen (`build (macos-latest)` im Workflow `Build WebRadio`, 0 Schritte, `runner_id 0`, „The job was not acquired by Runner of type hosted even after multiple attempts“; externes Runner-Problem, kein Codefehler). Für `eb54033` kein laufender Job; kein Re-Run ausgelöst. Doku-Commits starteten neue CI-Läufe (Stand 22.12.2026, 19:04 UTC: 13 erfolgreich, 6 in Arbeit, 1 queued/macOS; nicht vollständig abgewartet).
- Desktop: `final-desktop.log` BUILD=0; `final-desktop-test.log` TEST=0 inkl. `account-auth.test.js` 31/31; Lint 0 Fehler/201 Warnungen; i18n-Validierung Exit 0; Release-Validator `1.0.8-rc.2` erfolgreich. CI-Build-, Test- und Lint-Jobs auf `eb54033` erfolgreich.
- Website: Unit 113 Suites/1325 Tests; Integration 17 Suites bestanden/1 übersprungen (263 Tests bestanden/6 übersprungen), Exit 0, keine Open-Handle-Warnung; Typecheck Exit 0; Lint 0 Fehler/14 Warnungen; i18n-Audit Exit 0 (Altbestand nicht migrierter Dateien bleibt).
- Account-Linking, Vault/Persistenz, DPAPI/safeStorage, Refresh, Trennen/Widerruf: Ergebnisse aus Abschnitt 23 erneut gegen die Protokolle geprüft (gepackter RC2-Portable-Build, lokale Website/Test-DB/Testkonto, Laufzeit-Netzwerkumlenkung, kein Produktionstest).
- Finale Artefakte `dist/rc2/` erneut entpackt und geprüft: Installer 139.821.528 Bytes SHA-256 `3e849c2147a29a7c4367a8c0815ebc70a6f13827abc1e719cbeca817455f533d`, Portable 139.614.226 Bytes SHA-256 `1943f570ea070c6338a9db4f76eabff2422d489b3918971cad0ebce6922c4a82`, Blockmap 147.405 Bytes SHA-256 `022edc1f884f27ce25ef6e01f8fd78b9e641420a5bf9b8006fbf31f439ea3b04` (v2, 6684 Blöcke, Summe = Installergröße), `rc.yml` 364 Bytes SHA-256 `e1e7557f6daa1d19354c478c1f1600002ade87df06cfb013255bbd9609e9f7c2` (Version `1.0.8-rc.2`, Größe/SHA-512 passen zum Installer), `SHA256SUMS.txt` OK; `app.asar` in beiden identisch `516e2749affb3684981dd84fa80c58f011253dc87d123ec6b0a8046119509788`; `package.json` `webradio@1.0.8-rc.2`; `app-update.yml` Kanal `rc`; `ffmpeg.exe` in beiden vorhanden (82.797.568 Bytes, SHA-256 `04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00`); beide `NotSigned`.
- Sicherheit: keine Tokens/Secrets (`wbr_da_`, `wbr_dr_`, `wbr_ac_`, Testpasswort) in Diff, Logs, App-Stdout, Website-Dev-Log, Profildateien oder extrahierten Artefakten; geschützte Bereiche (IPC-Trust, K-6, Plugin-Broker, AudioEngine/AudioWorklet/PCM/DSP/EQ, FFmpeg-Architektur, Sandbox) im RC2-Diff unverändert. Produktion nur lesend geprüft.
- Dependabot (nur lesend abgefragt): 50 offene Alerts laut API (GitHub-Hinweis: 51; 3 kritisch, 30 hoch, 13 mittel, 4 niedrig; 48 Development-Scope, 2 Runtime-Scope u. a. `ws` hoch); `electron` 44.4.1 mit hohem Advisory (GHSA-jr5w-w6x2-84p9), Dependabot-PRs #41–#45 offen. Keine Ausnutzungsbewertung im Audit; als offener Prüfpunkt dokumentiert.

### Ergebnis
- **Dreiwege-Einordnung:** Vor RC2-Vorabveröffentlichung keine technische Code-Blockade festgestellt; als Einschränkung dokumentierbar: unsignierte Artefakte, fehlender Produktionstest, ausstehende rechtliche Freigabe (keine Freigabe behauptet), extern abgebrochener macOS-CI-Job, offene Dependency-Advisories, Website-PRs #11/#12, Renderer-Speicher/Tray-Mock/Linux/macOS; zwingend vor Stable: rechtliche Freigabe und passende Datenschutzerklärung, Produktionstest, Code-Signing, vollständig grüne CI, Advisory-Triage, Merges, Neubau.
- **RC2:** `RC2 BEDINGT RELEASEFÄHIG` als ausdrücklich gekennzeichnete, unsignierte GitHub-Vorabversion; Einschränkungen: unsignierte Artefakte, kein positiver Produktionstest mit dediziertem Testkonto, rechtliche Freigabe der Datenschutzerklärung ausstehend (veröffentlichte Fassung Stand 31.10.2026 mit Platzhaltern, ohne Desktop-Verknüpfung), extern abgebrochener macOS-CI-Job, offene Dependency-Advisories (Dependabot, u. a. `ws` und `electron`).
- **Stable 1.0.8:** `NICHT FREIGEGEBEN` (rechtliche Freigabe/Datenschutzerklärung, Produktionstest, Code-Signing, vollständig grüne CI, Triage/Behebung der Dependency-Advisories, Merges PR #49/Website #11/#12, Neubau mit neuen Hashes).
- Kein Merge, kein Tag, kein GitHub-Release, kein Deployment, keine Stable-Freigabe; Hauptarbeitsordner unverändert.

---

## 2026-12-22 – Account-Linking im gepackten RC2-Build untersucht (keine Produktänderung)

**Desktop-Branch:** `release/1.0.8-rc.2` (ab `dd62c09d2576b39075a806ad05cf4028762f7b61`)
**Website-Branch:** `fix/integration-db-close` (`de238238449f1adf3c0c4ee01dbb5261ca30252e`, unverändert)

### Änderungen
- Keine Produktcode-Änderung. Untersucht: `electron/core/services/AccountAuthService.js`, `electron/core/services/AccountTokenStore.js`, `electron/core/ipc/accountHandlers.js`, `renderer/components/settings/AccountSettings.jsx`, `electron/core/config/webradioEndpoints.js`, `electron/preload.js`, `electron/core/app/SettingsWindow.js` und die gepackte `app.asar`. Der Verdacht (Konto werde nicht gespeichert oder nach Neustart nicht angezeigt) bestätigte sich nicht; im gepackten RC2-Build mit echtem `safeStorage`, Oberfläche und Neustart wurde kein Fehler reproduziert.
- **Dokumentation:** `docs/releases/1.0.8-rc.2-acceptance.md`: Abschnitt 23 (Nachtrag 3) mit Testaufbau, Ergebnissen, Grenzen und Nachweis fehlender Tokens in Logs; Querverweise in den Abschnitten 8 und 9 ergänzt.

### Prüfung
- Gepackte finale Portable (`app.asar` SHA-256 `516e2749…9788`) mit isoliertem Profil, gegen lokale Website/Test-DB und Testkonto `e2e-desktop-link@webradio.test` (nur Test-DB); zur Laufzeit wurden die App-HTTP-Aufrufe auf die lokale Website umgelenkt, kein Quellcode-/Artefakt-Eingriff.
- Verknüpfen, Vault-Erstellung (1072 Bytes, `encrypted=true`, kein Klartext), Kontozuordnung, vollständiges Beenden (0 Prozesse), Neustart (Konto/Status wiederhergestellt), Token-Refresh (Rotation, alter Access-Token 401, neuer 200), Trennen (Vault entfernt, DB `client_revoked`), Remote-Widerruf (`DEVICE_REVOKED`, Vault entfernt): bestanden.
- Keine Tokens/Secrets (`wbr_da_`, `wbr_dr_`, `wbr_ac_`, Testpasswort) in App-Logs, App-Stdout, Website-Dev-Log oder Profildateien gefunden.
- Produktion nur lesend geprüft (Zustimmungsseite/Chunks vorhanden, Fehlerantworten schema-gleich); keine Produktionsdaten geändert, kein Produktionskonto erstellt.

### Grenzen
- Positiver Test gegen die Produktionswebsite bleibt mangels dediziertem Produktionstestkonto blockiert (A1/A2); das vorhandene `%APPDATA%\webradio`-Profil wurde nicht verändert.
- Keine Änderung an RC2-Bewertung/Blockaden (Signierung B3, Datenschutz A3, macOS-CI).

---

## 2026-12-21 – Finalisierung zur Releasefähigkeit: C4-Visualizer-Fix, B1-CI-Fix, finale Artefakte

**Desktop-Branch:** `release/1.0.8-rc.2` (ab `f682fb7d69c2727f29ca589d620f33aac31f02ce`)
**Website-Branch:** `fix/integration-db-close` (`de238238449f1adf3c0c4ee01dbb5261ca30252e`, unverändert)

### Änderungen
- **C4 – CPU-Last im Leerlauf (Desktop):** Ursache der auffälligen CPU-Last war die Visualizer-Schleife in `renderer/components/PlayerBar.jsx`. `initPlayer()` legt den Analyser bereits beim Start an; die `useEffect` startete `requestAnimationFrame(draw)` deshalb dauerhaft (ca. 60 fps) sobald das Hauptfenster sichtbar war, auch ohne Wiedergabe. Profil zeigte `getByteFrequencyData`/`requestAnimationFrame`/`clearRect`/`fillRect`, GPU-Prozess und Renderer verbrauchten zusammen ca. 0,26 Kern. Fix: Die Schleife läuft nur noch bei aktiver Wiedergabe (`effectivePlaying`), sonst wird das Canvas einmal geleert und die Effect-Abhängigkeit ist `[effectivePlaying]`. Keine Änderungen an AudioEngine, AudioWorklet, PCM/DSP/EQ, IPC-Trust, K-6, Plugin Broker, FFmpeg-Architektur oder Sandbox.
- **B1 – CI Ubuntu-Job (Desktop):** `build (ubuntu-latest, 26.x)` scheiterte an der vom Runner-Image vorkonfigurierten Fremdquelle `https://packages.microsoft.com/ubuntu/26.04/prod` (HTTP 403). Die benötigten Pakete kommen aus dem Ubuntu-Archiv. In `.github/workflows/ci.yml` wird diese Microsoft-APT-Quelle vor `apt-get update` entfernt (`sudo rm -f /etc/apt/sources.list.d/*microsoft*`). Keine Tests übersprungen, keine Prüfungen deaktiviert.
- **C3 – Installer/Update-Tests mit finalen Artefakten:** RC1→RC2-Update und saubere RC2-Neuinstallation in `%LOCALAPPDATA%\Programs\webradio` mit isolierten Testprofilen (`--user-data-dir`) geprüft: Installation, Erststart, Theme-Persistenz über Neustart, Schließen in den Tray, Wiederherstellen, explizites Beenden, Deinstallation, Erhalt der Testprofildaten. Die bestehende RC1-Installation und das RC1-Benutzerprofil wurden vorher gesichert und danach vollständig wiederhergestellt.
- **Dokumentation:** `docs/releases/1.0.8-rc.2-acceptance.md`: finale Artefaktgrößen/Hashes, C4-Messreihe vorher/nachher, C3-Ergebnisse, CI-Status ergänzt.

### Prüfung
- Desktop: `npm ci` Exit 0; `npm run build` Exit 0; `npm test` Exit 0 (alle Suites, `account-auth.test.js` 31/31); `npm run lint` 0 Fehler/201 Warnungen; `npm run i18n:validate` Exit 0; `node scripts/release/validate.js` erfolgreich.
- C4 (Portable, frisches Profil, Hauptfenster sichtbar/fokussiert, Leerlauf, 60 s): vorher +15,44 CPU-s (0,257 Kern; Renderer +5,27 s, GPU +10,16 s, Main +0,03 s); nachher +2,73 CPU-s (0,046 Kern; Renderer +2,03 s, GPU +0,27 s, Main +0,44 s). Renderer-Profil nachher: 99,94 % idle, keine Visualizer-Aufrufe. RAM stabil (ca. 537–551 MB WS).
- C3: Update-Installer Exit 0; installierte Version `1.0.8-rc.2`, 190 Dateien, `app.asar`-SHA-256 `516e2749affb3684981dd84fa80c58f011253dc87d123ec6b0a8046119509788`, `ffmpeg.exe` vorhanden, Registry `1.0.8-rc.2`, Startmenü-Verknüpfung vorhanden, `NotSigned`. Start bereit in 1,39 s (Neustart 0,98 s); Theme `obsidian` über Neustart erhalten; Schließen → unsichtbar, 5 Prozesse bleiben; Wiederherstellen funktioniert; `app.quit()` → 0 Prozesse. Deinstallation: Ordner/Registry/Verknüpfung entfernt, Testprofil unverändert, RC1-Profil unverändert. Neuinstallation: gleiche Werte, Start 1,27 s, Neustart 0,97 s, Theme `aurora` erhalten, Deinstallation sauber. RC1 danach wiederhergestellt (114 Dateien, `1.0.8-rc.1`, Registry `1.0.8-rc.1`, Profil-Hash `44546c2f…bcf2`, 47 Einträge).
- Artefakte: Installer 139.821.528 Bytes SHA-256 `3e849c2147a29a7c4367a8c0815ebc70a6f13827abc1e719cbeca817455f533d`; Portable 139.614.226 Bytes SHA-256 `1943f570ea070c6338a9db4f76eabff2422d489b3918971cad0ebce6922c4a82`; Blockmap 147.405 Bytes; `rc.yml` 364 Bytes, SHA-512/Größe passen zum Installer; `SHA256SUMS.txt` aktualisiert. Beide `NotSigned`.
- Website (unverändert): Unit 113 Suites/1325 Tests bestanden; Integration 17 Suites bestanden/1 übersprungen (263 Tests bestanden/6 übersprungen, Exit 0, keine Open-Handle-Warnung); Type-Check Exit 0; Lint 0 Fehler/14 Warnungen; i18n-Audit Exit 0.
- Produktion: keine Änderungen; Negativprobes unverändert dokumentiert. A1/A2-Positivtest weiterhin ohne dediziertes Testkonto blockiert; B3 weiterhin ohne Signaturzertifikat blockiert.

### Grenzen
- A1/A2-Positivpfad gegen Produktion, B3-Signierung und rechtliche Freigabe (A3) bleiben offen; siehe Abschnitt „Grenzen“ des vorherigen Eintrags.
- Keine Produktionsmigration, kein Deployment, kein Merge, kein Tag, kein Stable-Release.

---

## 2026-12-21 – Abschlussauftrag Gruppe A–C: Tray-Close-Fix, C1-Test-Teardown, Datenschutzabgleich

**Desktop-Branch:** `release/1.0.8-rc.2` (ab `d180fafc1bf634c6d1abe842b79e7a243ecfa2bc`)
**Website-Branch:** `fix/integration-db-close` (ab `master` `058ed9ec46dd570be2b5dc5883f0db3c1865b394`, Commit `de238238449f1adf3c0c4ee01dbb5261ca30252e`, PR #11)

### Änderungen
- **C3 – Tray/Close (Desktop):** `electron/core/app/MainWindow.js`: Das Hauptfenster blendet sich beim Schließen in den Tray aus (`app.isQuiting` prüfen, `event.preventDefault()`, `window.hide()`), statt die App zu beenden. `electron/main.js`: `before-quit` setzt `app.isQuiting = true` synchron, bevor Electron Fenster schließt. Das Tray-Menü „Beenden“ setzte `app.isQuiting` bereits; die App beendet sich dadurch weiterhin vollständig. Einstellungsfenster schließen normal. Keine Änderungen an IPC-Trust, K-6, Plugin Broker, AudioEngine/AudioWorklet/PCM/DSP/EQ, FFmpeg-Architektur oder Sandbox-Standardwerten.
- **C1 – Jest Open Handle (Website):** In sechs Integrationstests fehlte `await db.close()` im Teardown (`desktop-account-linking`, `news-media-s3`, `news-quota`, `news-scheduling`, `phase6`, `translation/public-delivery`; `phase6` hatte keinen `afterAll`). Teardown ergänzt; keine Produkt-/Sicherheitslogik geändert. Kein `forceExit`, keine Testentfernung.
- **A3 – Datenschutz (Desktop, Entwurf):** `docs/PRIVACY.md`: Abschnitt „WebRadio-Konto und Kontoverknüpfung“ um tatsächlich lokal gespeicherte Profil-/Geräteinformationen, fehlende Hardware-Kennung, Löschung beim Trennen und Verantwortlichkeit/Kontakt/Betroffenenrechte ergänzt; weiterhin ausdrücklich rechtlich nicht freigegeben. Neue technische Prüf-/Änderungsvorlage `docs/LEGAL_DESKTOP_ACCOUNT_LINKING_REVIEW.md` mit Status `TECHNISCH GEPRÜFT – RECHTLICHE FREIGABE AUSSTEHEND`.
- **Artefakte (Desktop, Neubau):** Nach dem C3-Fix und mit vollständigem `npm ci` neu gebaut (`UPDATE_CHANNEL=rc npm run dist -- --publish=never`). Der frühere Portable-/Installer-Build enthielt kein `resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe`; der Neubau enthält die gebündelte FFmpeg-Binary (deshalb größere Artefakte). Installer und Portable enthalten dieselbe `app.asar`; `rc.yml` und `SHA256SUMS.txt` passen zu den neuen Artefakten. Keine Signatur (weiterhin `NotSigned`).
- **Dokumentation:** `docs/releases/1.0.8-rc.2-acceptance.md`: Artefakt-Hashes/Größen aktualisiert und Nachtrag zum Abschlussauftrag ergänzt.

### Prüfung
- Desktop: `npm run build` Exit 0; `npm test` Exit 0; `npm run lint` 0 Fehler/201 Warnungen; `node scripts/release/validate.js` erfolgreich; `scripts/tests/window-manager.test.js` 6/6.
- Gepackte RC2 (Portable entpackt, eigenes Testprofil): Start bis Hauptfenster bereit ca. 1,2 s; 5 Prozesse im Leerlauf, 6 mit Einstellungen; RAM nach 60 s stabil (WS 678,4 → 657,9 MB, privat 374,4 → 324,3 MB nach Öffnen von Einstellungen/Konto); kumulierte CPU im 60-s-Leerlauf mit offenen Fenstern +22,1 s (ca. 0,37 Kern, auffällig, nicht optimiert). Schließen des Hauptfensters lässt Prozesse weiterlaufen und blendet nur aus; Wiederherstellen über Show/Fokus funktioniert; explizites Beenden über `app.quit()` beendet alle Prozesse ohne Reste; Neustart ca. 1,1 s mit gültiger `settings.json` (Hashänderung nur durch `updates.lastCheck`). Beschädigte Vault (Klartext-Sentinel) liefert `VAULT_CORRUPT`, keine Tokenanzeige, keine Sentinel-Einträge in Logs, Datei unverändert; SafeStorage-unavailable/basic_text weiterhin durch `account-auth.test.js` 31/31 abgedeckt. Testprofil archiviert, ursprüngliches RC1-Profil wiederhergestellt (`settings.json`-Hash `44546c2f…bcf2`), RC1-Installation unverändert.
- Tray-Menüpfade per Mock-Harness geprüft: Show/Fokus, Play/Pause, Stop, Einstellungen, Update-Prüfung, Beenden (`isQuiting=true`, `app.quit()`), Doppelklick, Tray-Destroy.
- Website: Einzeltest `desktop-account-linking` 19/19; volle Integration 17 Suites bestanden/1 übersprungen (S3), 263 Tests bestanden/6 übersprungen, keine „Jest did not exit“-Warnung, Exit 0; Unit 113 Suites/1325 Tests; Lint 0 Fehler; Type-Check Exit 0; PR #11 CI grün.
- Produktion: reine Negativprobes gegen `/api/v1/desktop/token`, `/api/v1/desktop/me`, `/api/v1/desktop/revoke`, `/api/account/desktop/authorize`, `/api/account/desktop/devices`; keine Produktionsdaten geändert. Positiver Account-Linking-Test gegen Produktion ohne dediziertes Testkonto nicht möglich (BLOCKIERT).
- B1 Geräteverwaltung: isolierte lokale Test-DB, Testaccount `rc2-b1-device@webradio.test`, 10 Geräte, 11. Gerät HTTP 409 `device_limit_reached`, UI-Widerruf einzelne/alle Geräte, bereits widerrufen, abgelaufene Sitzung, Desktop-/Mobile-Ansicht; Testdaten danach vollständig entfernt.
- B3 Signierung: kein gültiges Zertifikat/kein privater Schlüssel verfügbar; `BLOCKIERT – KEIN GÜLTIGES SIGNING-ZERTIFIKAT`.

### Grenzen
- Positiver Account-Linking- und Token-Persistenztest mit verknüpftem Konto im gepackten Build bleibt mangels dediziertem Produktionstestkonto blockiert.
- Rechtliche Freigabe der Datenschutzerklärung steht aus; veröffentlichte Produktionsfassung enthält weiterhin Platzhalter und keine Desktop-Verknüpfungsabschnitte.
- Keine Windows-Signierung; keine Produktionsmigration, kein Deployment, kein Merge, kein Stable-Tag.

---

## 2026-12-21 – RC2: Windows-Release-Abnahme und Account-Linking-E2E

**Branch:** `release/1.0.8-rc.2` (ab `main` `71794aa7adfd398f5e82993b996519ecd4fed02b`, isolierte Arbeitskopie)
**Website-Ausgangsstand:** `master` `058ed9ec46dd570be2b5dc5883f0db3c1865b394` (unverändert, kein Commit)

### Änderungen
- `package.json`, `package-lock.json`: Version `1.0.8-rc.1` → `1.0.8-rc.2`.
- `CHANGELOG.md`: Eintrag `v1.0.8-rc.2` ergänzt.
- `docs/releases/1.0.8-rc.2.md`: Release Notes RC2 ergänzt.
- `electron-builder.yml`: `portable.artifactName` auf `${productName}-${version}-win-${arch}-portable.${ext}` gesetzt. Ursache: NSIS- und Portable-Target nutzten denselben `artifactName`; der Portable-Build überschrieb den Installer, und `rc.yml` verwies danach auf die Portable-Binary.
- Dokumentation: RC2-Abnahmebericht unter `docs/releases/1.0.8-rc.2-acceptance.md`.
- Keine Änderungen an Website, Datenbankmigrationen, Produktionsdaten, Sandbox-Konfiguration (`osSandbox.enabled` bleibt Standard `false`) oder Sicherheitslogik.

### Prüfung
- `npm run build`: Exit 0. `npm test`: Exit 0. `npm run lint`: 0 Fehler, 201 Warnungen. `node scripts/release/validate.js`: erfolgreich.
- Website (isolierte Testumgebung): `desktop-auth`/`desktop-routes` 9/9 bestanden; `desktop-account-linking.integration.test.ts` 19/19 bestanden (Jest meldet offenen Handle, Exit 1).
- Isolierter Account-Linking-E2E (echte Electron-`safeStorage`, echte `AccountAuthService`, lokale Website mit eigener Test-DB, Testaccount `e2e-desktop-link@webradio.test`): 23/23 bestanden.
- Windows-Installation: Update RC1→RC2, Neuinstallation, Start, Trennen/Zwangsbeenden, Deinstallation, beschädigte Installation getestet; ursprüngliche RC1-Installation und Benutzerdaten danach aus Backup wiederhergestellt.
- Build-Artefakte: Installer `WebRadio-1.0.8-rc.2-win-x64.exe` (118.098.548 Bytes, SHA-256 `01ec9b81c384a3c83642e794e5fe29d8525f2cbebbfc66a0fd8693bfd46584f4`, nicht signiert) und Portable `WebRadio-1.0.8-rc.2-win-x64-portable.exe` (117.891.248 Bytes, SHA-256 `aa817dc14e6b7b325ed31337f67ec15384b773c6e05920d4b48a35c4e2e61dee`, nicht signiert).

### Grenzen
- Kein positiver Test gegen die Produktionswebsite (kein dafür vorgesehener Testaccount vorhanden); Ablauf nur in isolierter Testumgebung.
- Credential-Storage mit gepacktem Release und verknüpftem Konto nicht getestet (gepackte App ist an Produktionsdomain gebunden).
- Pull Request/CI auf GitHub nicht erstellt/abgewartet (GitHub-Schreibzugriff in dieser Umgebung nicht verfügbar).
- Datenschutzfassung v1 bleibt rechtlich nicht freigegeben.

---
## 2026-12-21 15:30:00 UTC - Phase 6: CI-Blocker und Kontoverknüpfungs-Feinschliff

**Ausführende Person:** Buffy (KI-Agent)
**Codenamen:** Keiner

### Änderung 1: Lokalisierungstests sind unabhängig von der Host-Sprache

**Betroffene Komponenten:**
- `scripts/tests/localization-api.test.js`

**Beschreibung der Änderung:**
Die Service-Tests setzen die Sprache jetzt explizit (Deutsch oder Englisch) und stubben `SettingsManager.get/update` im Speicher, statt die Systemsprache oder persistierte Einstellungen der Laufumgebung zu verwenden. Ein zusätzlicher Test prüft englische App-, Plugin- und Theme-Texte und den expliziten Wechsel auf Deutsch. Die Produktfunktionalität der Localization Engine bleibt unverändert.

**Grund und Ziel der Änderung:**
Die CI-Runner laufen unter `en-US`; drei Tests erwarteten ohne explizite Sprache deutsche Texte und schlugen fehl.

### Änderung 2: Kanonischer Pfadvergleich im SCSS-Compiler

**Betroffene Komponenten:**
- `electron/core/themes/ScssCompiler.js`
- `scripts/tests/scss-theme.test.js`

**Beschreibung der Änderung:**
Eintrags-, Import- und `loadedUrls`-Prüfungen des SCSS-Compilers vergleichen jetzt kanonische Pfade über `FilesPolicy.resolveTrustedUserDataRoot` (löst unter anderem Windows-8.3-Kurzpfade wie `RUNNER~1` und Verzeichnis-Aliase auf). Die Sicherheitsprüfung gegen Theme-Ausbrüche bleibt erhalten. Ein Regressionstest prüft die Kompilierung über einen Verzeichnis-Alias (Windows-Junction bzw. Symlink).

**Grund und Ziel der Änderung:**
Auf Windows-CI-Runnern meldete der Compiler bei gültigen Themes fälschlich „SCSS import escapes theme directory“; fünf Tests schlugen fehl.

### Änderung 3: Weitere Windows-Pfadvergleiche und Linux-Electron-Sandbox in der CI

**Betroffene Komponenten:**
- `scripts/tests/pluginManager.test.js`
- `scripts/tests/package-system.test.js`, `scripts/tests/package-integration.test.js`
- `scripts/tests/splash-window.test.js`, `scripts/tests/beta2-security.test.js`
- `.github/workflows/ci.yml`

**Beschreibung der Änderung:**
Tests vergleichen Pfade jetzt kanonisch über `fs.realpathSync.native` bzw. legen ihre temporären Wurzeln kanonisch an, damit Windows-Kurzpfade (`RUNNER~1`) nicht zu Fehlvergleichen mit den kanonisierten App-Pfaden führen. Betroffen sind PluginManager-Test 11, Package-System, Package-Integration, Splash-Window und der Symlink-Test in Beta.2-Security. Der Ubuntu-CI-Job setzt vor dem Electron-Splash-Smoke-Test die erwarteten Rechte (`root:root`, Modus `4755`) auf `node_modules/electron/dist/chrome-sandbox`; zuvor brach Electron auf dem GitHub-Runner wegen des nicht konfigurierten SUID-Sandbox-Helfers ab. Keine Änderung an der Anwendungsfunktionalität.

**Grund und Ziel der Änderung:**
Die Windows- und Linux-CI-Prüfungen sollen vollständig und reproduzierbar grün laufen.

### Änderung 4: Kontoverknüpfung – Geräte-Limit, Offline-Trennen und CodeQL-Hinweis

**Betroffene Komponenten:**
- `electron/core/services/AccountAuthService.js`
- `renderer/components/settings/AccountSettings.jsx`
- `electron/core/localization/locales/de-DE.json`, `en-US.json`
- `scripts/tests/account-auth.test.js`

**Beschreibung der Änderung:**
- `device_limit_reached` wird nicht mehr auf `SESSION_REVOKED` abgebildet, sondern als eigenes `DEVICE_LIMIT_REACHED` gemeldet und in der Einstellungsoberfläche verständlich angezeigt. Beim Token-Austausch bleiben dabei keine Tokens gespeichert.
- Nach einem lokalen Trennen ohne serverseitige Widerrufsbestätigung (`remoteRevoked: false`) zeigt die Einstellungsoberfläche einen Hinweis, die verknüpften Geräte im Webkonto zu prüfen.
- `_getAccessToken` wartet den geteilten Refresh-Promise mit `await` ab; das behebt den CodeQL-Hinweis „Missing await“ ohne Verhaltensänderung.

**Grund und Ziel der Änderung:**
Missverständliche Fehlermeldungen und ein fehlender Offline-Hinweis beim Trennen werden beseitigt; offene Review-Hinweise werden geschlossen.

---

## 2026-12-21 12:55:00 UTC - Desktop-Kontoverknüpfung (Phase 6)

**Ausführende Person:** Buffy (KI-Agent)
**Codenamen:** Keiner

### Änderung 1: Kontoverknüpfung mit der WebRadio-Website

**Betroffene Komponenten:**
- `electron/core/services/AccountAuthService.js` (neu)
- `electron/core/services/AccountTokenStore.js` (neu)
- `electron/core/ipc/accountHandlers.js` (neu)
- `electron/core/config/webradioEndpoints.js` (neu)
- `renderer/components/settings/AccountSettings.jsx` (neu)
- `electron/core/ipc/registerIpcHandlers.js`, `electron/preload.js`
- `renderer/components/settings/SettingsApp.jsx`, `SettingsSidebar.jsx`
- `electron/core/localization/locales/de-DE.json`, `en-US.json`
- `docs/PRIVACY.md`, `package.json`

**Beschreibung der Änderung:**
Die Desktop-App unterstützt die Verknüpfung mit einem WebRadio-Webkonto über OAuth 2.0 Authorization Code mit PKCE S256, Systembrowser und strikt an 127.0.0.1 gebundenem Loopback-Callback. Access-Tokens sind kurzlebig, Refresh-Tokens werden rotiert und bei Wiederverwendung wird die Sitzung widerrufen. Tokens verlassen den Main-Prozess nie und werden über `safeStorage` im OS-Keychain gespeichert; ohne sicheren Speicher wird fail-closed abgelehnt. Die IPC-Kanäle `account:status|connect|cancel|disconnect|refresh` sind auf das Settings-Fenster beschränkt und liefern keine Tokens oder Rohfehler. Die Einstellungen zeigen Kontostatus, Gerät, Offline-/Fehlerzustände sowie Verbinden, Aktualisieren und Trennen; die Website-Basis-URL ist zentralisiert und validiert. Der HTTP-Request-Timeout umfasst jetzt auch das Lesen des Antwort-Bodys. Ein Rate-Limit (HTTP 429) direkt nach dem Code-Tausch bei `/api/v1/desktop/me` wird als vorübergehend behandelt: Die neu ausgestellten Tokens bleiben gespeichert, die Sitzung bleibt widerrufbar und ein späterer Refresh klärt den Zustand.

**Grund und Ziel der Änderung:**
Sichere, widerrufbare Kontoverknüpfung zwischen Desktop-App und Website-API gemäß Phase 6, einschließlich Schutz vor Token-Diebstahl, Redirects, CSRF/Replay und unsicherer Speicherung.

### Änderung 2: Tests für Kontoverknüpfung

**Betroffene Komponenten:**
- `scripts/tests/account-auth.test.js` (neu)

**Beschreibung der Änderung:**
Automatisierte Node-Tests für TokenStore (safeStorage fail-closed, Klartextschutz), OAuth-/PKCE-/Loopback-Ablauf, Origin- und Redirect-Schutz, Refresh-Rotation, Single-Flight, Offline-/Timeout-Verhalten, Rate-Limits nach dem Token-Austausch, serverseitige Widerrufssignale (`device_revoked`, `account_suspended`, `reuse_detected`), IPC-Beschränkung, Preload-Isolation, Lokalisierung und UI-Integration (30 Tests).

**Grund und Ziel der Änderung:**
Regressionsschutz für die neue Kontoverknüpfung. Die Tests verwenden ein gemocktes `safeStorage`; echte Windows-Keychain-/Electron-Tests bleiben eine getrennte Release-Prüfung.

### Änderung 3: Vorbereitende Lint-Korrekturen für die CI

**Betroffene Komponenten:**
- `electron/core/services/MusicBrainzService.js`
- `electron/plugins/isolation/PluginEgressNetwork.js`
- `eslint.config.js`

**Beschreibung der Änderung:**
Bestehende, nicht zur Kontoverknüpfung gehörende ESLint-Blocker wurden ohne Laufzeitänderung behoben: Die absichtliche Kontrollzeichen-Regex erhält eine begründete Disable-Direktive, ein unnötiger Try/Catch-Rethrow wurde durch direktes `await` ersetzt, und die ESLint-Konfiguration parst die ESM-Test-Fixtures unter `scripts/tests/fixtures/**/*.js` als Module.

**Grund und Ziel der Änderung:**
`npm run lint` und die CI-Checks sollen für den Release-Branch vollständig grün sein; die Fehler bestanden bereits auf `main` und blockierten die CI-Prüfungen.

---

## 2026-12-06 01:58:00 UTC - Theme-Entwicklung und Window-Management-Fix

**Ausführende Person:** Devin (KI-Agent)
**Codenamen:** Keiner

### Änderung 1: Entwicklung von 6 neuen Themes

**Betroffene Komponenten:**
- `themes/obsidian/theme.json` (neu)
- `themes/obsidian/style.css` (neu)
- `themes/midnight/theme.json` (neu)
- `themes/midnight/style.css` (neu)
- `themes/emerald/theme.json` (neu)
- `themes/emerald/style.css` (neu)
- `themes/nordic-light/theme.json` (neu)
- `themes/nordic-light/style.css` (neu)
- `themes/aurora/theme.json` (neu)
- `themes/aurora/style.css` (neu)
- `themes/amethyst/theme.json` (neu)
- `themes/amethyst/style.css` (neu)

**Beschreibung der Änderung:**
Entwicklung von 6 neuen, hochwertigen und modernen Themes für das WebRadio-Desktopprogramm:

1. **Obsidian:** Dunkles Graphit mit Cyan-Akzenten für einen hochwertigen modernen Look
2. **Midnight:** Tiefes Navy mit dezenten violetten und blauen Akzenten
3. **Emerald:** Dunkle Oberflächen mit eleganten Smaragdgrün-Akzenten
4. **Nordic Light:** Helles, minimalistisches Design mit Weiß-, Grau- und Blautönen
5. **Aurora:** Moderne Oberflächen mit dezenten Farbverläufen und zurückhaltenden Glaseffekten
6. **Amethyst:** Dunkle Violetttöne mit eleganten helleren Akzenten

Jedes Theme hat eine eigene visuelle Identität und deckt alle UI-Elemente des Programms ab.

**Grund und Ziel der Änderung:**
Erweiterung der Theme-Auswahl für WebRadio-Benutzer. Bereitstellung von optisch unterschiedlichen, professionellen und modernen Themes ohne Änderung der bestehenden Funktionalität.

**Technische Auswirkungen:**
- Theme-Verzeichnis erweitert von 3 auf 9 Themes
- Alle Themes verwenden die bestehende Theme-Infrastruktur (theme.json + style.css)
- CSS-Variablen definieren alle UI-Elemente (Hintergrund, Text, Akzente, Schatten, etc.)
- Plugin-View-Fallback-Variablen enthalten für Plugin-Kompatibilität
- Release-Channel-Variablen enthalten für Badge-Kompatibilität
- Keine Änderungen an der Funktionalität oder Architektur des Programms

**Durchgeführte Tests:**
- Theme-Validierung mit ThemeValidator: Alle 9 Themes erfolgreich validiert
- Theme-Erkennung durch ThemeLoader: 10 Themes gefunden (6 neue + 3 bestehende + 1 weiteres)
- Theme-Manager-Initialisierung: Erfolgreich
- Theme-Test-Suite: 10 bestanden, 8 übersprungen (erfordert Electron app), 0 fehlgeschlagen

**Testergebnisse:**
- ✅ Alle Themes erfolgreich validiert
- ✅ Alle Themes vom ThemeLoader erkannt
- ✅ Theme-Manager initialisiert mit 10 Themes
- ✅ Keine Konflikte mit bestehenden Themes
- ✅ Theme-IDs gültig nach Regex `/^[a-z0-9-_]+$/i`
- ✅ Alle CSS-Dateien syntaktisch korrekt

**Bekannte Einschränkungen:**
- Keine bekannten Einschränkungen

**Noch offene Arbeiten:**
- Keine offenen Arbeiten für die Theme-Entwicklung

---

### Änderung 2: Window-Management-Fix für "Object has been destroyed" Fehler

**Betroffene Komponenten:**
- `electron/core/ipc/ipcTrust.js`
- `electron/core/app/WindowManager.js`

**Beschreibung der Änderung:**
Behebung eines Fehlers beim Schließen der Settings-Window und MainWindow. Die `unregisterMainWindow` und `unregisterSettingsWindow`-Funktionen in `ipcTrust.js` haben versucht, auf `window.webContents.id` zuzugreifen, wenn das webContents bereits zerstört war. Zusätzlich wurde ein `destroyed`-Event-Handler in WindowManager.js hinzugefügt.

**Grund und Ziel der Änderung:**
Verhinderung von Abstürzen beim Schließen von Fenstern. Der Fehler trat auf, wenn das webContents-Objekt bereits zerstört war, bevor der `closed`-Event-Handler ausgeführt wurde.

**Technische Auswirkungen:**
- `unregisterMainWindow` prüft jetzt, ob das Window oder webContents existiert und nicht zerstört ist
- `unregisterSettingsWindow` prüft jetzt, ob das Window oder webContents existiert und nicht zerstört ist
- WindowManager.js hinzugefügt: `destroyed`-Event-Handler für MainWindow (ersetzt/ergänzt `closed`-Handler)
- Verbesserte Fehlerbehandlung bei Window-Zerstörung

**Durchgeführte Tests:**
- Code-Review der Änderungen
- Logische Prüfung der Bedingungen
- Nicht: Runtime-Test (erfordert Anwendung neustart)

**Testergebnisse:**
- ✅ Code-Review bestanden
- ⏸️ Runtime-Test ausstehend (benötigt Anwendung neustart)

**Bekannte Einschränkungen:**
- Runtime-Test noch nicht durchgeführt

**Noch offene Arbeiten:**
- Runtime-Test durchführen (anwendung neustarten und Settings-Window schließen)

---

## Zusammenfassung

**Gesamtstatus:**
- Theme-Entwicklung: ✅ Abgeschlossen und erfolgreich getestet
- Window-Management-Fix: ⏸️ Implementiert, Runtime-Test ausstehend

**Betroffene Dateien insgesamt:**
- 12 neue Theme-Dateien
- 2 geänderte Core-Dateien

**Testabdeckung:**
- Theme-Validierung: 100% (9/9 Themes validiert)
- Theme-Erkennung: 100% (10/10 Themes erkannt)
- Window-Management-Fix: Runtime-Test ausstehend

**Nicht ausgeführte Schritte:**
- Runtime-Test für Window-Management-Fix (benötigt Anwendung neustart)

**Keine verlorenen Änderungen oder überschriebene Arbeit.**

---

## 2026-12-06 13:56:44 UTC - Beta.2: Plugin-Kommunikations- und Broker-Isolation

**Ausführender KI-Agent:** Buffy (Codebuff-KI-Agent)  
**Status:** Implementiert; Tests ausgeführt; Dokumentationsnachtrag abgeschlossen.  
**Codenamen:** Keiner  
**Bezug:** Gezielte Behebung des offenen P1-Befunds zur doppelten bzw. uneinheitlichen Kommunikation zwischen Plugin-Renderer und Main-Renderer.

### Zusammenfassung der Änderungen

Die Plugin-Kommunikation wurde auf zentrale, identitäts- und berechtigungsgeprüfte Wege konsolidiert. Der direkte Player-/Media-Broadcast des `MainPluginHost` und der direkte EventBus-Zugriff für Hooks wurden entfernt. Renderer-, Main-Plugin- und Broker-Kommunikation verwenden einheitliche Envelopes und kontextgebundene Abonnements. Der initiale Kontext wird über den Broker geladen; laufende Aufrufe enden nach einer Deaktivierung fail-closed.

Die bestehenden Plugin-Funktionen für Vanilla-/React-UIs, YouTube, externe HTTP(S)-APIs, OAuth, Radio-/Musikstreams, externe Medien und Player-Provider wurden nicht pauschal gesperrt. Interne Direktrouten wurden nur dort entfernt, wo keine bestehende Plugin-Funktion nachweislich davon abhing.

### Betroffene Komponenten und Dateien

**Produktionscode (geändert):**
- `electron/plugins/isolation/PluginBroker.js`
- `electron/plugins/isolation/PluginIdentityRegistry.js`
- `electron/plugins/isolation/MainPluginHost.js`
- `electron/plugins/isolation/PluginWorkerRuntime.js`
- `electron/plugins/isolation/mainPluginBootstrap.js`

**Tests (angelegt bzw. erweitert):**
- `scripts/tests/plugin-isolation.test.js`
- `scripts/tests/plugin-main-host-compat.test.js`
- `scripts/tests/plugin-ipc-boundary.test.js`
- `scripts/tests/electron-plugin-isolation.test.js`
- `scripts/tests/fixtures/electron-isolation/plugin-a/main.js`

**Konfiguration/Dokumentation:**
- `package.json` (Testkette ergänzt; weitere uncommittete Änderungen waren bereits vorhanden, genaue Zuordnung: **Unbekannt**)
- `docs/PLUGIN_ISOLATION.md` (neu/aktualisiert)
- `docs/THREAT_MODEL.md` (in dieser Arbeit um Kommunikations-/Broker-Abschnitte ergänzt; weitere uncommittete Änderungen: **Unbekannt**)
- `Pre_Changelog.md` (dieser Nachtrag)
- `PROJECT_AI_GUIDELINES.md` (vorhanden, in diesem Nachtrag nicht verändert)

**Nicht von diesem Eintrag beanspruchte Worktree-Änderungen:**  
Der Worktree war bereits vor Beginn dieser Arbeit umfangreich dirty. Theme-Verzeichnisse, fremde untracked Dateien und sonstige vorbereitete Änderungen wurden nicht angefasst. Eine vollständige Zuordnung aller fremden Änderungen ist aus dem vorliegenden Verlauf nicht möglich: **Unbekannt**.

### Konkrete Änderungen

#### `PluginBroker.js`

- `getMainContextSnapshot(pluginId, hostToken)` als zentrale, host-token- und identitätsgeprüfte Quelle für den initialen Main-Kontext ergänzt.
- Storage- und Settings-Snapshot nur noch bei den jeweiligen Permissions und ausschließlich für die eigene Plugin-ID; ohne Permission leere Werte.
- Der rohe Player-State wird nur bei `player`-Permission geliefert; `media-control` mit Capability `media-controls` erhält ausschließlich die URL-freie Projektion.
- `getMainPlayerState` als Kompatibilitätshelfer auf den zentralen Snapshot abgestützt.
- `subscribeMainHooks` für deklarierte Lifecycle-Hooks über Host-Token; alte Hook-Listener werden bei erneuter Subscription, leerer Deklaration, Rebind und Deaktivierung entfernt.
- Hooks bleiben ohne `events`-Permission nutzbar, sind aber auf die vom Host deklarierten bekannten Lifecycle-Events beschränkt und keine frei aufrufbare RPC-Route.
- Event-, Player-, Media- und WebSession-Abonnements pro Ausführungskontext idempotent gemacht.
- Identitätsprüfung in `_send`, `_dispatch` und `_callTransport`; kein identitätsloser Transport-Fallback.
- In-Flight-Aufrufe nach Deaktivierung, Rebind oder Policy-Ersetzung fail-closed beendet.
- Dokumentierte Event-Namen mit Punkten (z. B. `station.changed`, `plugin.<id>.*`) für `events.subscribe` wieder zugelassen.
- `player.setVolume` verlangt eine echte, endliche Number; coercible Strings und Nullwerte werden abgewiesen.

#### `PluginIdentityRegistry.js`

- Eindeutige, monotone Bindungs-IDs statt zeitbasierter `Date.now()`-Werte; schnelle Rebind-Vorgänge bleiben unterscheidbar.
- `isIdentityCurrent` für die Prüfung, ob eine konkrete Renderer-/Main-Identität noch aktuell ist.
- Idempotente Policy-Registrierung, damit ein identisches Policy-Objekt bestehende Bindungen nicht unnötig zurücksetzt.

#### `MainPluginHost.js`

- Kein direkter Player-/Media-Broadcast an alle Hosts mehr.
- Kein eigener EventBus-Zugriff für Hooks mehr; Hooks laufen über `PluginBroker.subscribeMainHooks`.
- Einheitlicher Push-Envelope `{ type, payload }` für Player-, Event-, Media- und Hook-Nachrichten.
- Initialer Kontext über `getMainContextSnapshot`; keine direkten Storage-/Settings-/Player-Lesezugriffe am Broker vorbei.
- Toter `eventSubscriptions`-Zustand und die zugehörige direkte Aufräumlogik entfernt.
- Warnung bei normalen Plugins ohne deklarierte Hooks vermieden.

#### `PluginWorkerRuntime.js`

- Getrennte Caches für rohen Player-State und URL-freien Media-State.
- Media-Pushes überschreiben den rohen Player-State nicht mehr.
- `mediaControls.getState()` und `mediaControls.subscribe()` verwenden den Media-Cache.
- Media-Zustand wird vor der Speicherung und Zustellung auf die dokumentierten, URL-freien Felder projiziert.

#### `mainPluginBootstrap.js`

- Einheitliche Verarbeitung von `{ type, payload }` für Player-, Event-, Media- und Hook-Pushes.
- `hook`-Verarbeitung ergänzt.
- Legacy-Envelope-Formen nur als Kompatibilitätsfallback für ältere Hosts beibehalten.

#### Tests

- Regressionstests für zwei getrennte Plugins, jeweils genau eine Eventzustellung.
- Unberechtigte IPC-/RPC-Anfragen, unbekannte Sender und Hauptfenster.
- Manipulierte Absenderidentitäten und falsche Host-Token.
- Doppelte Eventzustellung nach wiederholter Subscription, Rebind und Policy-Ersetzung.
- Ungültige Payloads vor Seiteneffekten.
- Deaktivierung während laufender Broker- und Provider-Aufrufe.
- Neustart/Neuregistrierung und Rebind.
- Berechtigte externe API- und Medienzugriffe auf Broker-Ebene.
- Dokumentierte Event-Namen mit Punkten.
- Media-only-Main-Plugin erhält nur eine URL-freie Projektion.
- Deklarierte Hooks ohne `events`-Permission sowie Cleanup bei leerer Deklaration.
- Getrennte Player-/Media-Caches im `PluginWorkerRuntime`.
- Echter Electron-Lauf mit zwei Plugin-Kontexten und einem tatsächlichen `player.state`-Push an einen Subscriber im Utility-Prozess.

Die Tests mocken den Broker nicht; sie verwenden die echte Broker-Grenze. Der Netzwerk-Transport in einem Test für erlaubte externe Zugriffe ist gestubbt, um keine echten externen Dienste aufzurufen.

### Grund und Ziel der Änderung

Der offene P1-Befund bestand darin, dass privilegierte Plugin-Kommunikation über mehrere, teilweise am Broker vorbeiführende Wege laufen konnte. Ziele waren:

- eine nachvollziehbare, zentrale und überprüfbare Kommunikationsgrenze,
- Identitätsprüfung anhand des tatsächlichen Absenders,
- keine doppelte oder veraltete Eventzustellung,
- kein Umgehen von Berechtigungs-, Identitäts- oder Isolationsprüfungen,
- Erhalt der bestehenden Plugin-Funktionen und Erweiterungsmöglichkeiten.

### Technische Auswirkungen

- Renderer-Plugins und Main-Plugins kommunizieren über denselben Broker-Vertrag; der Broker ist die zentrale Prüfstelle für Identität, Policy, Transport und Lifecycle.
- Abonnements sind an einen konkreten Ausführungskontext gebunden und werden bei Rebind, Policy-Ersetzung und Deaktivierung zentral aufgeräumt.
- Der Main-Host hält keinen eigenen globalen Player-Listener und keinen direkten EventBus-Hook-Pfad mehr.
- Initiale Kontextdaten sind permission-gefiltert; Media-only-Plugins erhalten keinen rohen Player-State mit Stream-URLs.
- Der Bootstrap bleibt zu älteren Hosts kompatibel, ohne die neuen Envelopes aufzugeben.
- Die Plugin-UI-, Player-, Netzwerk-, OAuth-, Radio- und Provider-Funktionen bleiben erhalten; die Änderungen betreffen die Kommunikations- und Lifecycle-Grenze.

### Durchgeführte Tests

Ausgeführt im Projektroot `D:\Development\Source\Javascript\Sicherung`:

```text
node --check electron/plugins/isolation/PluginBroker.js
node --check electron/plugins/isolation/PluginIdentityRegistry.js
node --check electron/plugins/isolation/MainPluginHost.js
node --check electron/plugins/isolation/PluginWorkerRuntime.js
node --check electron/plugins/isolation/mainPluginBootstrap.js
```

```text
node scripts/tests/plugin-isolation.test.js
node scripts/tests/plugin-main-host-compat.test.js
node scripts/tests/plugin-ipc-boundary.test.js
```

```text
npx electron scripts/tests/electron-plugin-isolation.test.js
npx electron scripts/tests/electron-plugin-manager-transport.test.js
```

```text
npm test
```

### Testergebnisse

- Syntaxprüfungen: **bestanden** (`syntax-ok`).
- `plugin-isolation.test.js`: **37 bestanden, 0 fehlgeschlagen**.
- `plugin-main-host-compat.test.js`: **alle Tests bestanden**.
- `plugin-ipc-boundary.test.js`: **alle Tests bestanden**.
- `electron-plugin-isolation.test.js`: **alle Tests bestanden** (echter Electron-/Utility-Prozess-Lauf).
- `electron-plugin-manager-transport.test.js`: **alle Tests bestanden**.
- `npm test`: **Exit-Code 0**; die vollständige Testkette einschließlich Beta.2-Sicherheits-, Runtime-, UI-, EventBus-, Isolations- und Performance-Tests bestand.
- Keine fehlgeschlagenen Tests im letzten vollständigen Lauf.

**Nicht durchgeführt beziehungsweise nicht live verifiziert:**
- YouTube-, OAuth- und echte Radio-/Musikstream-Anbieter wurden nicht mit echten Anbieter-Credentials Ende-zu-Ende getestet.
- Der Netzwerk-Client wurde in einem Isolations-Test durch einen Stub ersetzt; die bestehenden Netzwerk-/Medienpfade wurden auf Broker-Ebene geprüft, nicht gegen jeden externen Anbieter.
- Eine Betriebssystem-Sandbox für den Utility-Prozess wurde nicht hergestellt und nicht behauptet.

### Sicherheitsgrenzen: technisch durchgesetzt versus logisch

**Technisch durchgesetzt im Anwendungscode:**
- Renderer-Identität wird ausschließlich aus dem tatsächlichen `event.sender.id` abgeleitet.
- Broker-Methoden prüfen Identität, Host-Token, Policy und Permission vor privilegierten Seiteneffekten.
- Ohne aktuelle Identität gibt es keinen Transport-Fallback.
- Abonnements und In-Flight-Aufrufe werden bei Deaktivierung/Rebind fail-closed beendet.
- Der Main-Host broadcastet Player-/Media-Zustand nicht mehr direkt an alle Hosts.
- Storage/Settings/Player im initialen Snapshot sind permission-gefiltert.
- Media-only-Plugins erhalten keine rohe Stream-URL.
- Hook-Subscriptions sind host-token-authentifiziert und auf deklarierte Lifecycle-Events beschränkt.

**Weiterhin logisch beziehungsweise außerhalb des Codes:**
- Der Utility-Prozess ist keine Betriebssystem-Sandbox; ein entschlossener Angreifer kann die VM-Grenze prinzipbedingt überwinden. Das ist im Bedrohungsmodell dokumentiert.
- Der Main-Prozess bleibt eine Vertrauensgrenze; ein kompromittierter Main-Prozess kann nicht durch den Host-Token geschützt werden.
- EventBus-Namensräume begrenzen das Emittieren, sind aber keine kryptografische Geheimhaltung zwischen Plugins.
- Ein Plugin mit `events`-Permission und Kenntnis eines exakten Event-Namens kann diesen abonnieren; die Namespace-Prüfung ist eine logische, keine kryptografische Grenze.
- Der Hook-Kanal ist ein bewusster, host-authentifizierter Lifecycle-Kanal ohne separate `events`-Permission; er ist auf die bekannten Hooks beschränkt und keine freie RPC-Methode.

### Auswirkungen auf die Plugin-Kompatibilität

Erhalten beziehungsweise wiederhergestellt:
- Vanilla- und React-Plugin-UIs,
- YouTube-Wiedergabe und Player-Provider-Registrierung,
- externe HTTP-/HTTPS-APIs über die bestehende Policy-Allowlist,
- OAuth- und externe Login-Pfade,
- Radio-/Musikstreams und externe Medien,
- Main-Plugin-Hooks ohne `events`-Permission,
- Media-only-Main-Plugins mit initialem URL-freiem Snapshot,
- dokumentierte Event-Namen mit Punkten,
- Legacy-Envelope-Fallback im Bootstrap.

Entfernt wurden nur interne Direktrouten, für die keine bestehende Plugin-Funktion nachweislich abhing:
- direkter `MainPluginHost`-Player-/Media-Broadcast,
- direkter EventBus-Zugriff des Hosts für Hooks.

Bekannte Verhaltensänderung: `player.setVolume` akzeptiert nur noch echte Numbers. Plugins, die bisher coercible Strings wie `"0.5"` übergeben haben, werden abgewiesen; das ist beabsichtigte Eingabevalidierung.

### Bekannte Einschränkungen und noch offene Sicherheitsrisiken

1. **Keine OS-Sandbox:** Der Utility-Prozess bleibt trotz eingeschränktem Loader keine vollständige Betriebssystem-Sandbox.
2. **Main-Prozess vertrauenswürdig:** Der Host-Token schützt vor fremden Plugin-Kontexten, nicht vor einem kompromittierten Main-Prozess.
3. **EventBus logisch getrennt:** Keine kryptografische Isolation zwischen Plugins.
4. **Externe Anbieter nicht live getestet:** YouTube, OAuth, echte Radio-/Musikstreams und externe APIs wurden nicht mit echten Anbieter-Credentials durchgespielt.
5. **Strikte Volume-Validierung:** Kann Randfälle in Dritt-Plugins sichtbar machen, die bisher coercible Werte verwendeten.
6. **Initialer Snapshot permission-gefiltert:** Plugins ohne `storage`-/`settings`-Permission erhalten keinen initialen Cache; der Zugriff wäre über die Context-APIs ohnehin untersagt.

### Noch offene Arbeiten

- Keine funktionalen Codeänderungen im Rahmen dieses Dokumentationsnachtrags.
- Eine externe Live-Verifikation der Anbieterpfade (YouTube, OAuth, echte Radio-/Musikstreams) ist nicht durchgeführt und bleibt offen.
- Eine Betriebssystem-Sandbox für Plugin-Prozesse ist nicht Teil dieser Änderung und bleibt ein separates Sicherheitsvorhaben.
- Ein separater Re-Audit der finalen Änderungen ist nicht Teil dieses Eintrags; die dokumentierten Testergebnisse stammen aus den tatsächlich ausgeführten lokalen Testläufen.

### Abschlussstatus

- **Implementierung:** abgeschlossen für den P1-Kommunikationsbefund.
- **Tests:** ausgeführt; letzter vollständiger `npm test`-Lauf mit Exit-Code 0.
- **Dokumentation:** dieser Eintrag ergänzt; bestehende Einträge anderer Agenten wurden nicht verändert.
- **Git:** keine Commits, Pushes, Merges, Releases oder Deployments; der bestehende dirty Worktree blieb erhalten.

**Bewertung des P1-Befunds:** **BEHOBEN** im Rahmen der beschriebenen Anwendungsgrenzen; die verbleibenden Risiken betreffen die OS-Sandbox, die Vertrauenswürdigkeit des Main-Prozesses und nicht live getestete externe Anbieter.

---

## 2026-12-07 19:30:00 UTC - Egress Gate – Phase 0 und Phase 1 (Laborimplementierung)

**Ausführende Person:** Devin (KI-Agent)
**Codenamen:** Egress Gate – Labor
**Bezug:** Gemeinsamer Laborauftrag Phase 0 + Phase 1 für P2-003 DNS-Rebinding-Schutz

### Zusammenfassung der Änderungen

Implementierung der Grundarchitektur für einen kontrollierten, DNS-sicheren Egress-Proxy für Plugin-WebSessions. Die Implementierung ist ausschließlich für den Laborbetrieb aktivierbar (WEBRADIO_EGRESS_LAB=1) und umfasst:

- Phase 0: Proxy-Grundarchitektur (Worker, Supervisor, Registry)
- Phase 1: PluginViewHost-Integration mit Proxy-Gate und lokaler Asset-Server HMAC/CORS-Vertrag

Die Implementierung ist ein Labor-Feature und nicht für Produktionsfreigabe vorgesehen.

### Betroffene Komponenten und Dateien

**Neue Dateien (Phase 0):**
- `electron/plugins/isolation/PluginEgressRegistry.js` (neu, 487 Zeilen)
- `electron/plugins/isolation/PluginEgressProxyWorker.js` (neu, 435 Zeilen)
- `electron/plugins/isolation/PluginEgressProxySupervisor.js` (neu, 360 Zeilen)

**Geänderte Dateien (Phase 1):**
- `electron/plugins/isolation/PluginViewHost.js` (erweitert um Egress-Integration)
- `electron/core/plugins/PluginHttpServer.js` (CORS-Header erweitert)

### Konkrete Änderungen

#### PluginEgressRegistry.js

Zentrale Registry für Egress-Profile und Session-Zuordnung:

- Invarianten: Eine Partition = ein Profil, eine WebContents-ID = ein Profil
- Zustände: unconfigured, configuring, ready, blocked, orphaned, destroyed
- Single-Flight-Konfiguration für parallele Aufrufe
- Profil-Konflikt-Erkennung (PROFILE_CONFLICT)
- HMAC-Schlüssel-Verwaltung für lokale Asset-Authentifizierung
- Credential-Rotation-Unterstützung
- Shutdown-Cleanup

#### PluginEgressProxyWorker.js

HTTP-Proxy-Worker mit DNS- und IP-Pinning:

- HTTP-Proxy Listener auf 127.0.0.1 (nur Loopback)
- HTTPS CONNECT für TLS-Tunneling ohne MITM
- DNS-Auflösung mit IP-Pinning (geprüfte IP wird für Socket verwendet)
- IP-Prüfung gegen private/reservierte Adressen (IPv4 und IPv6)
- Proxy-Authentifizierung (Basic Auth)
- Lokale Asset-Server-Ausnahme mit HMAC-Prüfung
- Socket-Piping für CONNECT-Tunnel
- Fail-Closed bei DNS-Fehlern oder privaten Adressen

#### PluginEgressProxySupervisor.js

Supervisor für Proxy-Worker im Main-Prozess:

- Start/Stop von Proxy-Workern
- Utility-Prozess-Management
- Credential-Generierung (zufällig 32 Byte)
- HMAC-Schlüssel-Generierung (zufällig 32 Byte)
- Neustart-Limit (max 3 in 10 Minuten)
- Health-Checks (alle 30 Sekunden)
- Credential-Rotation
- Shutdown-Cleanup

#### PluginViewHost.js

Integration des Proxy-Gate vor loadURL:

- Import von EgressRegistry und EgressProxySupervisor
- Initialisierung im Konstruktor (nur wenn Labor aktiv)
- _configureEgressProxy-Methode vor loadURL-Aufruf
- Registrierung bei EgressRegistry
- Proxy-Worker-Start mit Asset-Server-Informationen
- Session-Proxy-Konfiguration (fixed_servers, <-loopback bypass)
- resolveProxy-Prüfung (DIRECT führt zu Fehler)
- webRequest onBeforeSendHeaders für HMAC-Injektion
- Labor-Feature-Flag WEBRADIO_EGRESS_LAB

#### PluginHttpServer.js

CORS-Header-Erweiterung für HMAC-Vertrag:

- Access-Control-Allow-Headers erweitert um "X-WebRadio-Egress"
- Ermöglicht CORS-Preflight für lokale Asset-Anfragen

### Grund und Ziel der Änderungen

**Ziel:** Laborimplementierung einer kontrollierten, DNS-sicheren Egress-Architektur zur Adressierung von P2-003 (DNS-Rebinding und DNS-TOCTOU-Risiken für externe Plugin-Ressourcen).

**Grund:** Die bestehende Broker-Implementierung pinnt DNS für API-Anfragen, aber direkte Chromium-Subressourcen (Bilder, Audio, Video, iFrames) haben eine theoretische DNS-TOCTOU-Lücke. Ein kontrollierter Egress-Proxy soll diese Lücke schließen, ohne die Plugin-Funktionalität pauschal einzuschränken.

### Technische Auswirkungen

- Neue Komponenten sind ausschließlich im Laborbetrieb aktiv (WEBRADIO_EGRESS_LAB=1)
- Normaler Anwendungsbetrieb bleibt unverändert
- Proxy läuft nur auf 127.0.0.1 (kein öffentlicher Open Proxy)
- Credentials und HMAC-Schlüssel werden nur im Speicher gehalten
- Phase 0.4, 0.5, 0.6, 1.3, 1.4, 1.5 bleiben ausstehend (Tests, Test-Plugin, Regressionstests)
- Keine Änderungen an PluginWebSessionManager, YouTube, OAuth, MediaHub
- Keine OS-Sandbox für Main-Plugins

### Durchgeführte Tests

**Syntax-Prüfungen:**
- node --check electron/plugins/isolation/PluginEgressRegistry.js
- node --check electron/plugins/isolation/PluginEgressProxyWorker.js
- node --check electron/plugins/isolation/PluginEgressProxySupervisor.js

**Ergebnisse:**
- ✅ Syntax-Prüfungen bestanden

**Nicht durchgeführt:**
- Echte Electron-Laufzeittests
- Proxy-Authentifizierungstests in Electron 44.4.1
- DNS-Rebinding-Simulationstests
- Lokale Asset-Server HMAC/CORS-Tests
- Isoliertes Test-Plugin
- Regressionstests

### Bekannte Einschränkungen und offene Punkte

**Einschränkungen:**
- Labor-Feature ist nicht produktionsbereit
- Utility-Prozess-Kommunikation nicht getestet
- Proxy-Worker in Utility-Prozess nicht live gestartet
- resolveProxy-Prüfung nicht in echter Electron-Umgebung verifiziert
- HMAC/CORS-Vertrag nicht mit echtem ES-Modul-Import getestet
- Neustart-Limit und Health-Checks nicht live verifiziert

**Offene Punkte:**
- Phase 0.4: PluginNetworkPolicy-Erweiterung
- Phase 0.5: PluginEgressTestHarness
- Phase 0.6: Laboraktivierung WEBRADIO_EGRESS_LAB (Flag ist bereits in Registry, aber nicht dokumentiert)
- Phase 1.3: Isoliertes Test-Plugin
- Phase 1.4: Echte Electron-Laufzeittests
- Phase 1.5: Regressionstests und vollständige Testkette

### Sicherheitsmodell

**Implementierte Schutzmaßnahmen:**
- Proxy-Listener ausschließlich auf 127.0.0.1
- DNS-Auflösung mit IP-Pinning im Proxy
- IP-Prüfung gegen private/reservierte Adressen
- Fail-Closed bei DNS-Fehlern
- Proxy-Authentifizierung
- HMAC-Vertrag für lokale Asset-Ausnahmen
- No bypass rules (nur <-loopback)
- Neustart-Limit für Proxy-Worker

**Verbleibende Risiken:**
- Utility-Prozess ist keine OS-Sandbox
- Main-Prozess bleibt vertrauenswürdig
- Proxy-Implementierung nicht live getestet
- Chromium-Proxypfade nicht vollständig verifiziert
- Labor-Feature kann versehentlich aktiviert werden (Umgebungsvariable)

### Auswirkungen auf bestehende Funktionen

**Erhalten:**
- Normaler Anwendungsbetrieb (ohne WEBRADIO_EGRESS_LAB)
- Broker-API-Netzwerk (bereits DNS-gepinnt)
- Plugin-Views, CSP, Session-Isolation
- YouTube, OAuth, externe APIs (nicht verändert)

**Laborbetrieb:**
- Plugin-Views verwenden Egress-Proxy
- Lokale Assets laufen über Proxy mit HMAC
- Externe Ressourcen laufen über Proxy mit DNS-Pinning

### Abschlussstatus

- **Implementierung:** Phase 0.1, 0.2, 0.3, 1.1, 1.2 abgeschlossen; Phase 0.4, 0.5, 0.6, 1.3, 1.4, 1.5 ausstehend
- **Tests:** Syntax-Prüfungen bestanden; keine echten Laufzeittests
- **Dokumentation:** dieser Eintrag ergänzt
- **Git:** keine Commits, Pushes, Merges, Releases oder Deployments; der bestehende dirty Worktree blieb erhalten

**Labor-Status:** **GRUNDARCHITEKTUR IMPLEMENTIERT, ABER NICHT GETESTET**

Die Implementierung der Kernkomponenten ist abgeschlossen, aber ohne echte Electron-Laufzeittests, Proxy-Authentifizierungsverifikation und Regressionstests kann das Labor nicht als erfolgreich betrachtet werden. Die ausstehenden Phasen (Tests, Test-Plugin, Regressionstests) sind erforderlich für eine vollständige Laborfreigabe.

**Keine Produktionsfreigabe.** Das Feature ist ausschließlich für Laborzwecke vorgesehen und erfordert separate Tests und Freigaben vor einer möglichen Produktionsintegration.

---

## 2026-12-07 19:40:00 UTC - Egress Gate – Integration in WebRadio-Startprozess

**Ausführende Person:** Devin (KI-Agent)
**Codenamen:** Egress Gate – Startintegration
**Bezug:** Integration der Egress-Gate-Laborimplementierung in den bestehenden WebRadio-Startprozess

### Zusammenfassung der Änderungen

Integration des Egress Gate in den Application-Lifecycle von WebRadio. Die Egress-Komponenten werden jetzt im Laborbetrieb während des Starts initialisiert und vor dem Plugin-Start bereitgestellt. Die Laboraktivierung ist gegen gepackte Builds geschützt.

### Betroffene Komponenten und Dateien

**Geänderte Dateien:**
- `electron/core/Application.js` (Egress-Integration in Startprozess, Laboraktivierungsprüfung, Shutdown-Handler)
- `electron/plugins/isolation/PluginIsolationManager.js` (Egress-Komponenten an PluginViewHost übergeben)
- `electron/plugins/isolation/PluginViewHost.js` (Egress-Komponenten von außen empfangen)

**Neue Dateien:**
- `scripts/tests/fixtures/egress-lab-plugin/plugin.json` (Test-Plugin-Manifest)
- `scripts/tests/fixtures/egress-lab-plugin/renderer.js` (Test-Plugin-Renderer)
- `docs/EgressGate-Lab.md` (Labor-Dokumentation)

### Konkrete Änderungen

#### Application.js

**Importe erweitert:**
- Import von `PluginEgressRegistry` und `PluginEgressProxySupervisor`

**Konstruktor erweitert:**
- `egressRegistry`, `egressSupervisor`, `egressLabEnabled` Felder hinzugefügt

**Neue Methoden:**
- `_checkEgressLabEnvironment()` – Prüft Laborumgebung und aktiviert Egress Gate wenn zulässig
- `_initializeEgressGate()` – Initialisiert Egress Proxy (Platzhalter für echte Proxy-Initialisierung)

**Startprozess erweitert:**
- `egress-lab-check` BootupDiagnostics-Marker vor `storage-init`
- Egress-Prüfung vor anderen Initialisierungen
- Egress-Initialisierung vor PluginHttpServer-Start

**Laboraktivierungsprüfung:**
- `WEBRADIO_EGRESS_LAB=1` muss gesetzt sein
- `app.isPackaged` muss `false` sein
- `NODE_ENV` darf nicht `production` sein
- Abweisung bei gepackten Builds

**Shutdown erweitert:**
- EgressSupervisor.shutdown() vor PluginHttpServer.stop()
- EgressRegistry.shutdown()
- Fehlerbehandlung für Egress-Shutdown

#### PluginIsolationManager.js

**initialize() erweitert:**
- Empfang von `egressRegistry` und `egressSupervisor` aus options
- Weitergabe an PluginViewHost.initialize()

#### PluginViewHost.js

**Konstruktor angepasst:**
- Egress-Komponenten werden nicht mehr selbst instanziiert
- Empfang von `egressRegistry` und `egressSupervisor` aus options

#### Test-Plugin

**Minimaler Test-Plugin-Stub:**
- `plugin.json` mit minimalen Berechtigungen
- `renderer.js` mit Vanilla-Renderer-Plugin
- Location: `scripts/tests/fixtures/egress-lab-plugin/`

**Hinweis:** Test-Plugin ist noch nicht in Plugin-Discovery integriert.

#### Labor-Dokumentation

**docs/EgressGate-Lab.md:**
- Aktivierungsanleitung
- Sicherheitsprüfung
- Start-Progress-Schritte
- Verwendete Komponenten
- Proxy-Lifecycle
- Test-Plugin
- Fehlerzustände
- Sicherheitsgrenzen
- Noch nicht implementierte Phasen

### Grund und Ziel der Änderungen

**Ziel:** Integration des Egress Gate in den bestehenden WebRadio-Startprozess, damit das Labor automatisch und kontrolliert initialisiert wird, ohne manuelle Prozess-Starts.

**Grund:** Die vorherige Implementierung der Egress-Komponenten war nicht in den Application-Lifecycle eingebunden. Ein echter Laborbetrieb erfordert jedoch, dass der Proxy vor dem Plugin-Start bereitsteht und automatisch mit dem Application-Shutdown beendet wird.

### Technische Auswirkungen

- Normaler Betrieb (ohne WEBRADIO_EGRESS_LAB) bleibt unverändert
- Laborbetrieb wird durch Application gesteuert
- Egress-Komponenten werden zentral in Application initialisiert
- Laboraktivierung ist gegen gepackte Builds geschützt
- Egress-Shutdown ist in Application.shutdown() integriert

### Durchgeführte Tests

**Syntax-Prüfungen:**
- node --check electron/core/Application.js
- node --check electron/plugins/isolation/PluginIsolationManager.js

**Ergebnisse:**
- ✅ Syntax-Prüfungen bestanden

**Nicht durchgeführt:**
- Echter Application-Start mit Laborflag
- Splash-Progress-Integrationstests
- Laboraktivierungsprüfung in echter Electron-Umgebung
- Egress-Proxy-Start im Application-Lifecycle
- Test-Plugin-Integration
- Regressionstests

### Bekannte Einschränkungen und offene Punkte

**Einschränkungen:**
- `_initializeEgressGate()` ist ein Platzhalter ohne echte Proxy-Initialisierung
- Test-Plugin ist nicht in Plugin-Discovery integriert
- Egress-Proxy-Worker wird nicht in Utility-Prozess gestartet
- Keine echte Electron-Laufzeittests

**Offene Punkte:**
- Phase 0.4: PluginNetworkPolicy-Erweiterung
- Phase 0.5: PluginEgressTestHarness
- Phase 1.3: Test-Plugin in Plugin-Discovery integrieren
- Phase 1.4: Echte Electron-Laufzeittests
- Phase 1.5: Regressionstests und vollständige Testkette

### Sicherheitsmodell

**Implementiert:**
- Laboraktivierung nur in Entwicklungsumgebung
- Laboraktivierung abgelehnt bei gepackten Builds
- Egress-Komponenten zentral in Application verwaltet
- Shutdown-Cleanup in Application.shutdown()

**Verbleibende Risiken:**
- Laborflag kann versehentlich in Entwicklungsumgebung gesetzt werden
- Proxy-Initialisierung ist ein Platzhalter
- Keine echte Proxy-Authentifizierungsverifikation
- Keine echte resolveProxy-Prüfung

### Auswirkungen auf bestehende Funktionen

**Erhalten:**
- Normaler Anwendungsbetrieb (ohne WEBRADIO_EGRESS_LAB)
- Alle bestehenden Plugin-Funktionen
- Plugin-Discovery und Plugin-Manager

**Laborbetrieb:**
- Egress Gate wird von Application gesteuert
- Proxy wird vor Plugin-Start initialisiert
- Proxy wird beim Shutdown beendet

### Abschlussstatus

- **Implementierung:** Start-Integration abgeschlossen; echte Proxy-Initialisierung ausstehend
- **Tests:** Syntax-Prüfungen bestanden; keine echten Laufzeittests
- **Dokumentation:** Labor-Dokumentation erstellt; Pre_Changelog ergänzt
- **Git:** keine Commits, Pushes, Merges, Releases oder Deployments; der bestehende dirty Worktree blieb erhalten

**Labor-Status:** **STARTINTEGRATION IMPLEMENTIERT, ABER ECHTE PROXY-INITIALISIERUNG AUSSTEHEND**

Die Integration in den Startprozess ist abgeschlossen, aber die eigentliche Proxy-Initialisierung in `_initializeEgressGate()` ist ein Platzhalter. Ohne echte Proxy-Initialisierung, Test-Plugin-Integration und Laufzeittests kann das Labor nicht als erfolgreich betrachtet werden.

**Keine Produktionsfreigabe.** Das Feature ist ausschließlich für Laborzwecke vorgesehen und erfordert weitere Tests und Freigaben vor einer möglichen Produktionsintegration.

---

## 2026-12-07 20:25:00 (lokal) - Egress Gate: Startintegration im Labor fertiggestellt und verifiziert

**Ausführende Person:** Buffy (KI-Agent)
**Codenamen:** Egress Gate - Labor

### Ausgangszustand und Sicherung

- Branch `main`, HEAD `9a2a5d3b4ff3496f56c478825a0eefe3ddf73966`.
- Der dirty Worktree mit den vorhandenen Plugin-Isolationsänderungen blieb vollständig erhalten; es wurden keine fremden Änderungen gestasht, zurückgesetzt oder bereinigt.
- Die früheren Sicherungen `Egress-Gate-Lab-20261207-1927` und `-1935` wurden nur read-only geprüft und nicht als vollständig angenommen.
- Neue vollständige Sicherung außerhalb des Repositorys: `D:/Development/Backups/WebRadio/Egress-Gate-Lab-20261207-195111-full`.
- Inhalt: 515 Live-Dateien, eine HEAD-Kopie der gelöschten Datei, `git-status-all.txt`, `staged.diff`, `unstaged.diff`, Branch/HEAD, `sha256-checksums.txt` und `backup-summary.txt`.
- Verifikation der Sicherung: 0 Fehler, `BACKUP_VERIFIED=YES`.

### Implementierte Änderungen

**1. Vollständige DNS-/IP-Prüfung**
- `electron/plugins/isolation/PluginEgressNetwork.js` (neu): IPv4-/IPv6-Tabellen für private, reservierte, Dokumentations-, Benchmarking-, Multicast-, Link-Local-, ULA-, NAT64-, Teredo-, 6to4- und Spezialbereiche; CNAME-/A-/AAAA-Prüfung; Ablehnung des gesamten Hosts bei einem privaten Treffer; IP-Pinning-Kandidaten; Self-Test.
- Die frühere unvollständige Prüfung wurde ersetzt, nicht abgeschwächt.

**2. Zentrale, unveränderliche Laboraktivierung**
- `electron/plugins/isolation/PluginEgressLabActivation.js` (neu): `app.isPackaged === false`, `process.defaultApp === true`, `NODE_ENV === "development"` (fehlend ist kein Development), `WEBRADIO_EGRESS_LAB=1`, `WEBRADIO_EGRESS_LAB_CONFIRM=I_UNDERSTAND_THE_RISKS` und Prüfung des WebRadio-Development-Checkouts.
- Die Entscheidung wird in `Application` einmal getroffen, eingefroren und nur noch gelesen. Registry, Supervisor und ViewHost haben keine eigene Aktivierungslogik.

**3. Echter Blackhole**
- `electron/plugins/isolation/PluginEgressBlackhole.js` (neu): echter Loopback-Listener, der jede Verbindung sofort schließt.
- Blockierte Profile werden auf diesen Port umgestellt; `DIRECT`, PAC und SOCKS sind keine Ausweichroute.

**4. Echter Utility-Proxy**
- `electron/plugins/isolation/PluginEgressProxyWorker.js` vollständig ersetzt: Message-Loop über `process.parentPort`, Basic-Auth, Health-Endpunkt, HTTP, CONNECT, WebSocket-Upgrade, DNS-Pinning, vollständige IP-Prüfung, Header-Stripping, Asset-Token `/plugins/<token>/`, HMAC `v1.<profileId>.<hmac>`, Lab-Ziel-Origins, Socket-Piping und Fail-Closed.
- Der Worker lädt keinen Plugin-Code.

**5. Supervisor**
- `electron/plugins/isolation/PluginEgressProxySupervisor.js` ersetzt: `utilityProcess.fork()`, Nonce-Handshake, Loopback-/Port-/Generationen-Validierung, 407/200-Health-Preflight, Health-Intervall, Crash-Blockade, Neustart mit Backoff und Limit, dauerhafte Blockade, Credential-Rotation und `getRuntimeConfig`.
- Start-Timeout und Nicht-Loopback-Bindung werden fail-closed abgelehnt.

**6. EgressRegistry**
- `electron/plugins/isolation/PluginEgressRegistry.js` ersetzt: Profilinvarianten, `setProxy()`/`resolveProxy()`-Gate, HMAC-Injection nur für die exakte Asset-Origin, Blackhole bei Blockade, Auth-Port-Zuordnung, Restart-Reapply, sofortige Profilauflösung nach der letzten View, kein DIRECT.
- Electron 44.4.1 exponiert `session.partition` nicht zuverlässig; die exakte Partition wird beim Erzeugen der View intern an die Session gebunden und nie aus Renderer-Eingaben gelesen.

**7. Labor-Runtime und Test-Harness**
- `electron/plugins/isolation/PluginEgressLabRuntime.js` (neu): Reihenfolge Blackhole -> Control-Proxy -> Health -> Profile -> Test-Plugin -> Assets -> Sicherheitstests -> ready; Login-Handler; Shutdown während des Starts; Single-Flight; ausschließlich Fixture-Plugin; Prüfung, dass der normale PluginManager uninitialisiert und leer ist und genau eine View/ein Asset-Plugin existiert.
- `electron/plugins/isolation/PluginEgressLabHarness.js` (neu): lokaler Testserver, echte Runtime, Login-Aufzeichnung, Proxy-Anfrage, Proxy-Kill ohne Direktzugriff, Blackhole-Test und Shutdown.

**8. PluginViewHost, Netzwerk-Policy und Asset-Server**
- `electron/plugins/isolation/PluginViewHost.js`: Egress-Gate lädt die View erst nach Profil-READY; sichtbare Fehlerseite; Unregister bei Destroy; `skipDns` für proxied Profile; exakte Lab-Ziel-Origins; Egress-Komponenten werden bei `initialize()` tatsächlich übernommen (zuvor wurden sie ignoriert).
- `electron/plugins/isolation/PluginNetworkPolicy.js`: `skipDns` und exakte, vom Runtime registrierte `labTargetOrigins`.
- `electron/core/plugins/PluginHttpServer.js`: `getPluginToken()`, exakte Host-Policy nur für `127.0.0.1:<port>`.

**9. Application und Splash**
- `electron/core/Application.js`: zentrale Aktivierungsprüfung vor der Initialisierung; echte Egress-Komponenten; Laborzweig ohne PluginManager/Plugin-Discovery; Runtime-Sequenz; Egress-Shutdown auch bei nicht vollständig initialisierter App; Plugin-Updates im Labor übersprungen.
- `renderer/splash.html`: neun echte Egress-Schritte in `STEP_LABELS`/`STEP_ORDER`, monotone Fortschrittsanzeige (`Math.max`) und sichtbare Fehleranzeige. Keine zweite Fortschrittsanzeige.

**10. Test-Plugin und Fixtures**
- `scripts/tests/fixtures/egress-lab-plugin/plugin.json`: Test-Plugin ohne `main`.
- `renderer.js`, `module.js`, `style.css`, `image.svg`: Laden von Script, ES-Modul, CSS und Bild sowie `window.__egressLabAssetState`.
- Im Labor wird ausschließlich dieses Fixture geladen; MediaHub, normale Renderer-/Main-Plugins und Benutzer-Plugins werden nicht gestartet oder verändert.

**11. Tests**
- `scripts/tests/egress-network.test.js` (neu): 16 Grenzfalltests.
- `scripts/tests/egress-lab.test.js` (neu): Registry, Proxy, HTTP, CONNECT, WebSocket, Assets/CORS/HMAC, Blackhole, Supervisor-Neustart/Limit.
- `scripts/tests/egress-assets.test.js` (neu): echter `PluginHttpServer`, Host-Policy, OPTIONS/CORS, Token, Profile.
- `scripts/tests/egress-lab-startup.test.js` (neu): Aktivierungsmatrix, Startreihenfolge, Single-Flight, Shutdown während des Starts, Nur-Fixture-Allowlist, Login-Fehlerpfade, Splash-Marker.
- `scripts/tests/electron-egress-lab.test.js` (neu): echter Electron-44.4.1-Laufzeittest.
- `scripts/tests/electron-application-egress.test.js` (neu): echter Application-Integrationstest.
- `scripts/tests/electron-full-start.test.js` (neu): vollständiger Application.start()-Smoke-Test.
- `electron/plugins/isolation/PluginEgressLabTarget.js` (neu): lokaler Loopback-Testendpunkt für Runtime und Harness.
- `package.json`: neue Node-Tests in `npm test`; separate `test:egress-electron`, `test:egress-application` und `test:egress-full`.

### Fehlerbehebungen während der Umsetzung

- `await` in nicht-async `PluginViewHost.ensureView()` entfernt.
- Falscher Import des Supervisors aus der Registry korrigiert.
- WebSocket-Test hing wegen unref'ter Stop-Promise; Stop-Timer in Worker, Blackhole und Supervisor werden jetzt referenziert.
- Proxy-Ausfall mit dauerhaftem Neustartlimit blockiert nun auch den Supervisor-Worker und beendet ihn.
- Electron-Session-Partition wird intern gebunden, weil `session.partition` in Electron 44.4.1 nicht verfügbar ist.
- `PluginViewHost.initialize()` übernimmt `egressRegistry`/`egressSupervisor` jetzt tatsächlich.
- Test-Plugin-Policy wird vor `ensureView()` beim Broker registriert.
- Plugin-Worker erhält `labMode` und exakte `labTargetOrigins`.
- Asset-Prüfung wartet, bis Script, Modul, CSS und Bild tatsächlich geladen sind.
- Shutdown während des Starts verhindert einen späten Proxy-Start.
- Hop-by-Hop-Header werden inklusive aller im `Connection`-Header nominierten Felder sowie `TE`/`Trailer` entfernt.
- `getAuthForProxyPort()` akzeptiert nur noch einen tatsächlich laufenden Worker mit exakt passendem Port.
- `egress-profiles` wird erst nach einem echten READY-Profil abgeschlossen.
- Das Neustartlimit wird durch zwei echte Prozessausfälle erreicht und geprüft.
- Bei fehlgeschlagenem Blackhole-`setProxy()` wird die betroffene View geschlossen und das Ereignis gemeldet.
- Application und Harness nutzen dieselbe `startFull()`-Sequenz.
- Die No-Direct-Prüfung der Runtime verwendet `session.resolveProxy()` statt nur den Registry-Status.
- Die Aktivierungsentscheidung ist auch bei wiederholtem Aufruf unveränderlich.
- CNAME-SERVFAIL/Timeout wird nicht mehr verschluckt, sondern fail-closed abgelehnt.
- `PluginNetworkPolicy` nutzt dieselbe vollständige IP-Klassifikation wie der Proxy.
- Die Runtime führt vor `markReady()` eine echte Zielanfrage über das Profil sowie einen wegwerfbaren Worker-Kill-/No-Direct-Test aus; erst danach wird READY gesetzt.
- Integrationen (inkl. YouTube-Main-Plugin) werden im Labor vollständig übersprungen.
- Der Harness simuliert eine kontrollierte DNS-Antwort und weist den 502-/DNS_FAILED-Pfad nach.
- Vor dem eigentlichen `loadURL()` läuft ein Asset-Preflight in derselben Session/Partition.
- Eine WebContents-ID ist strikt an genau eine Egress-Partition gebunden.
- Der Supervisor akzeptiert keinen Proxy-Start ohne Selbsttest mehr.
- Shutdown während des Starts wartet auf den Start und räumt späte Komponenten auf.
- Der Blackhole-Test verlangt einen tatsächlichen Socket-Abschluss, nicht nur Connect.
- HTTP-Upstream-Sockets werden für den Shutdown mitgeführt.
- Die IPv6-Tabelle blockiert zusätzlich `2001::/23` und `2620:4f:8000::/48`.

### Tests und tatsächlicher Status

- `node scripts/tests/egress-network.test.js`: **17/17 bestanden**.
- `node scripts/tests/egress-assets.test.js`: **6/6 bestanden**.
- `node scripts/tests/egress-lab-startup.test.js`: **10/10 bestanden**.
- `node scripts/tests/egress-lab.test.js`: **39/39 bestanden**, inklusive echtem Neustartlimit, vollständiger Hop-by-Hop-Header-Bereinigung, WebContents-Partitionsbindung und echtem privatem Nicht-Asset-Ziel.
- `electron scripts/tests/electron-egress-lab.test.js` (Electron 44.4.1): **23/23 bestanden**, darunter echter `app.login`, `authInfo.port`, Asset-Laden, Proxy-Zielanfrage, kontrollierte DNS-Fehler und Proxy-Kill ohne Direktzugriff.
- `electron scripts/tests/electron-application-egress.test.js` (Electron 44.4.1): **12/12 bestanden**, echte `Application._checkEgressLabEnvironment()` und `Application._initializeEgressLab()` mit Runtime, Asset-Preflight, No-Direct-Nachweis vor READY, Fixture-Plugin, Assets, Bootup-Schritten und Shutdown.
- `electron scripts/tests/electron-full-start.test.js` (Electron 44.4.1): **10/10 bestanden**, vollständige `Application.start()`-Kette mit temporärem isoliertem `userData`, Splash/Storage/Window/IPC/Lab, Asset-Preflight, No-Direct-Nachweis vor READY, genau einem Fixture-Plugin, keinem Main-Plugin-Host und sauberem Shutdown.
- `npm test`: **Exit 0**, vollständige bestehende Kette einschließlich der neuen Node-Tests. Keine bestehenden Tests entfernt oder abgeschwächt.

**Bewertungsgrenzen:** Die Electron-Tests nutzen verborgene Fenster und lokale Loopback-Ziele. Ein interaktiver manueller Splash-Start wurde nicht durchgeführt; die Splash-Marker, die monotone Fortschrittslogik und die echte Application-Sequenz sind über die Start-, Application- und Full-Start-Tests geprüft. Die vollständige `Application.start()`-Kette inklusive Splash, Storage, Window und IPC wurde mit einem isolierten temporären `userData` automatisiert durchlaufen. Es gab keine externen Netzwerkziele, keine System-DNS-/Firewalländerungen, keine echten Konten und keine Produktionszugriffe.

### Auswirkungen und Einschränkungen

- Normaler WebRadio-Start ohne alle Laborbedingungen bleibt unverändert; keine Egress-Konfiguration, keine Session-Änderung, keine Plugin-Umstellung.
- Laborbetrieb startet ausschließlich das Fixture-Plugin und blockiert bei jedem Fehler fail-closed.
- Keine Produktionsfreigabe; Phasen 2-4 bleiben gesperrt.
- Keine Commits, Pushes, Merges, Releases oder Deployments.
- `CHANGELOG.md` blieb unverändert.

### Abschlussstatus

**EGRESS GATE - STARTINTEGRATION IM LABOR VERIFIZIERT**

Die Startintegration, der echte Utility-Proxy, die profilgebundene Electron-Authentifizierung, die vollständige DNS-/IP-Prüfung, der Blackhole-/Fail-Closed-Pfad, die lokalen Assets mit HMAC/CORS, das ausschließliche Fixture-Plugin und der sichtbare Splash-Fortschritt wurden im lokalen Labor implementiert und mit echten Electron-44.4.1-Laufzeittests sowie der vollständigen `npm test`-Kette geprüft.

**Keine Produktionsfreigabe.**

---

## 2026-12-07 21:55 – Egress Gate – Extended Isolation: Phase 2 (WebSessions)

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Betroffene Dateien und Komponenten**
- `electron/core/plugins/PluginWebSessionManager.js`
- `electron/plugins/isolation/PluginEgressRegistry.js`
- `electron/plugins/isolation/PluginEgressLabRuntime.js`
- `electron/plugins/isolation/PluginIsolationPolicy.js`
- `electron/core/plugins/CapabilityRegistry.js`
- `electron/core/plugins/PluginAPI.js`
- `electron/plugins/isolation/PluginBroker.js`
- `electron/core/Application.js`
- `scripts/tests/web-session.test.js`
- `scripts/tests/egress-lab-startup.test.js`
- `scripts/tests/phase2-websession-policy.test.js` (neu)
- `scripts/tests/electron-websession-egress.test.js` (neu)
- `docs/WebSession-Egress.md` (neu)
- `docs/EgressGate-Lab.md`

**Beschreibung der Änderungen**
- `PluginWebSessionManager.configureEgress()` als opt-in Egress-Pfad; der normale WebSession-Pfad bleibt unverändert.
- Synchrones `create()`; `load()`, `openLogin()` und `reload()` warten auf das READY-Profil und prüfen den exakten Loopback-Profilport.
- Eine WebContents-ID wird strikt einer Partition zugeordnet; mehrere Sessions/Plugins erhalten getrennte Profile und Partitionen.
- Typbewusste Ressourcenprüfung für Navigation, Iframes, Bilder, Medien, WebSockets sowie Script/Style/XHR; OAuth-Origins sind ausschließlich Top-Level-Navigationen.
- Private/reservierte Ziele, fremde Origins, unbekannte Schemata und Redirects werden fail-closed geprüft.
- Null-WebContents-Authentifizierung ist auf den exakten Proxy-Port, den laufenden Worker und die WebSession-Origins des Profils begrenzt; allgemeine `externalOrigins`/Capability-Origins werden dafür nicht verwendet.
- Policy-Änderungen beenden eine bestehende WebSession fail-closed; unerwartet zerstörte WebContents geben Registry-Zuordnung und Profil frei.
- Neue Capabilities `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin`, `oauth-origin` sowie Manifest-Origins für die jeweiligen Ressourcentypen.
- Der Login-Handler behandelt einen fehlenden WebContents ohne pauschale Credential-Freigabe.

**Ziel und Begründung**
WebSessions sollen denselben Egress-, DNS-/IP- und Fail-Closed-Standards wie Renderer-Plugin-Views unterliegen, ohne bestehende Login-, Cookie- und Medienfunktionen pauschal zu entfernen.

**Auswirkungen auf bestehende Funktionen**
- Ohne `configureEgress()` bleibt der bisherige WebSession-Pfad unverändert.
- Cookies, Cache und Storage bleiben partitioniert.
- OAuth-Origins können als Top-Level-Login-Seiten geladen werden, erhalten aber keine automatischen API-/Medienrechte.
- Bestehende WebSession-Tests bleiben bestanden.

**Tests und Testergebnisse**
- `node scripts/tests/phase2-websession-policy.test.js`: **7/7 bestanden** (Iframe-only-Origin, OAuth-Navigation, getrennte Ressourcentypen, private Ziele, READY-Gate, Profilfehler).
- `electron scripts/tests/electron-websession-egress.test.js`: **16/16 bestanden** (echtes Electron 44.4.1; zwei Sessions, zwei Plugins, Cookies, openLogin/reload, exakter Proxy-Port, fremdes WebContents, echter Service-Worker-HTTP-Pfad, Null-WebContents-Handler, Proxy-Kill ohne Direktzugriff, Destroy).
- `node scripts/tests/web-session.test.js`: **33/33 bestanden**.
- `node scripts/tests/egress-lab-startup.test.js`: **10/10 bestanden**.
- `node scripts/tests/egress-lab.test.js`: **39/39 bestanden**.
- `node scripts/tests/egress-network.test.js`: **17/17 bestanden**.
- `node scripts/tests/egress-assets.test.js`: **6/6 bestanden**.
- `electron scripts/tests/electron-egress-lab.test.js`: **23/23 bestanden**.
- `electron scripts/tests/electron-application-egress.test.js`: **12/12 bestanden**.
- `electron scripts/tests/electron-full-start.test.js`: **10/10 bestanden**.

**Einschränkungen und offene Punkte**
- Keine Produktionsfreigabe, keine gepackten Builds, keine echten Konten.
- Im echten Service-Worker-Lauf ordnete Electron die Login-Ereignisse dem Seiten-WebContents zu; ein echtes `webContents === null` wurde dabei nicht beobachtet. Der Null-Pfad ist über den installierten Handler/Registry-Test abgedeckt, nicht über ein echtes SW-Login-Ereignis.
- Service-Worker-WebSockets wurden nicht separat ausgeführt.
- Ein echter externer OAuth-Provider wurde nicht durchlaufen.
- Der Proxy prüft Host/Port/DNS/IP, nicht TLS-Inhalte oder URL-Pfade.

**Tatsächlicher Umsetzungsstatus**
**PHASE 2 ABGESCHLOSSEN – lokale Laborgrenze.** Keine Produktionsfreigabe. Die Abnahme stützt sich auf echte Electron-Laufzeittests und die vollständige bestehende Egress-/WebSession-Testkette; die genannten Service-Worker-/OAuth-Grenzen bleiben dokumentiert.

## 2026-12-07 22:03 – Egress Gate – Extended Isolation, Phase 3 (MediaHub/MusicBrainz/OAuth)

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Betroffene Dateien und Komponenten**
- `electron/core/services/MusicBrainzService.js` (neu)
- `electron/plugins/isolation/PluginBroker.js`
- `electron/plugins/isolation/PluginViewHost.js`
- `electron/plugins/isolation/pluginViewPreload.js`
- `electron/plugins/isolation/PluginIsolationPolicy.js`
- `electron/plugins/isolation/PluginWorkerRuntime.js`
- `electron/plugins/isolation/PluginNetworkClient.js`
- `electron/core/plugins/PluginHttpServer.js`
- `electron/core/plugins/CapabilityRegistry.js`
- `package.json`
- `scripts/tests/musicbrainz-service.test.js` (neu)
- `scripts/tests/electron-musicbrainz-bridge.test.js` (neu)
- `scripts/tests/electron-musicbrainz-csp.test.js` (neu)
- `scripts/tests/ytmusic-bridge-compat.test.js` (neu)
- `scripts/tests/plugin-isolation.test.js`
- `docs/MediaHub-Egress.md` (neu)

**Beschreibung der Änderungen**
- Fester Core-Dienst `MusicBrainzService`: baut ausschließlich `https://musicbrainz.org/ws/2/artist/` mit Künstlername, nutzt `PluginNetworkClient` (DNS-Prüfung, IP-Pinning, Redirect-/Größen-/Zeitlimit) und liefert projizierte Artist-/Tag-Daten. Queue begrenzt auf max. einen Request pro Sekunde.
- Broker-Methode `mediahub.musicBrainzArtistSearch` mit `player`-Permission und `external-origin`-Capability; kein URL-Parameter, keine allgemeine Netzwerkfreigabe.
- Die Broker-Route ist zusätzlich hart an die MediaHub-Renderer-Identität gebunden; fremde Plugins mit `player + external-origin` erhalten `CAPABILITY_DENIED`. Queue-Limit und eigenes Broker-Rate-Limit (30/10 s) verhindern aufgestaute Anfragen.
- MediaHub-spezifische Preload-Brücke: `PluginViewHost` übergibt die Plugin-ID als zusätzliches Argument; nur die MediaHub-View ersetzt exakt den MusicBrainz-Artist-`GET` durch den Broker-RPC. Andere Plugins und andere URLs bleiben unverändert.
- MediaHub-Main-Import der echten `ytmusic-bridge.js` wird durch einen reinen vm-Stub ersetzt. Der Stub öffnet keine Ports, führt keinen Plugin-Code aus und meldet `available:false`; MediaHub-Navigation und klassischer Mixer-Fallback bleiben funktionsfähig. Die echte YT-Music-Engine bleibt bis zu einem OS-isolierten Sidecar (Phase 4) blockiert.
- `PluginHttpServer` liefert keine Dot-Verzeichnisse mehr aus; die Prüfung nutzt den real aufgelösten Pfad, blockiert Junction-/Symlink-Umgehungen und liest die Datei anschließend über den geprüften realen Pfad/File-Deskriptor. Die veraltete `.runtime/ytmusic-bridge.json` mit totem Port/Token kann dadurch nicht mehr vom Renderer erreicht werden; es wird keine Plugin-Datei gelöscht oder überschrieben.
- `CapabilityRegistry` und `PluginIsolationPolicy` prüfen Capability-Origins jetzt exakt; der bisherige Subdomain-Zweig ist entfernt. Es gibt weiterhin keine `*.google.com`-/`*.youtube.com`-Pauschale.
- Fehler im gepinnten `PluginNetworkClient` behoben: Node-`lookup` mit `all:true` erhält nun ein Adress-Array; dadurch funktioniert der echte MusicBrainz-Aufruf.
- `package.json` nimmt die neuen Node-Tests in `npm test` auf und trennt Electron-Sicherheits- und Sandbox-Probe-Skripte.
- Keine installierten MediaHub-Dateien überschrieben; keine Produktionsmigration.

**Ziel und Begründung**
Die vorhandene MediaHub-Funktion sollte mit der gehärteten Architektur wieder nutzbar werden, ohne dem Renderer eine allgemeine externe Origin, dem Main-Plugin `fs`/`http`/`child_process` oder dem YT-Sidecar unbeschränkte Rechte zu geben.

**Auswirkungen auf bestehende Funktionen**
- MusicBrainz-Suche funktioniert wieder über den Broker; Live-Aufruf gegen MusicBrainz ohne Konto erfolgreich.
- MediaHub-Initialisierung und Navigation funktionieren mit dem Bridge-Stub; die YT-Music-Engine meldet bewusst „nicht verfügbar“ und nutzt den klassischen Mixer.
- YouTube-Wiedergabe über dynamische `googlevideo.com`-Hosts ist nicht freigegeben und nicht nachgewiesen; dafür ist eine eigene, typgebundene Capability mit Manifest-Zustimmung erforderlich.
- OAuth-Architektur (Systembrowser, Loopback, PKCE, CredentialManager, Settings-only) bleibt unverändert; Tokens bleiben im Main-Prozess.

**Tests und Testergebnisse**
- `node scripts/tests/musicbrainz-service.test.js`: **6/6 bestanden** (inkl. Queue-/DoS-Grenze).
- `node scripts/tests/electron-musicbrainz-bridge.test.js`: **3/3 bestanden** (echter Electron-Preload/IPC-Pfad).
- `node scripts/tests/electron-musicbrainz-csp.test.js`: **3/3 bestanden** (restriktive CSP, sofortiger Renderer-fetch, Nicht-Treffer bleibt CSP-blockiert).
- Echter MusicBrainz-Live-Aufruf (Radiohead, ohne Konto): **BESTANDEN**, HTTP 200, drei Artists, Tags.
- `node scripts/tests/ytmusic-bridge-compat.test.js`: **4/4 bestanden** (Stub, Fremd-Plugin-Abgrenzung, exakte Main-Origin, Main-Init/Navigation).
- `node scripts/tests/plugin-isolation.test.js`: **40/40 bestanden** (inkl. MusicBrainz-Capability/Player-Bindung, exakter Capability-Origins und fail-closed YouTube-CDN).
- `node scripts/tests/pluginHttpServer.test.js`: **27/27 bestanden** (inkl. Dot-Verzeichnis- und Junction-/Symlink-Block).
- `npm test`: **BESTANDEN** (Exit 0; neue Node-Tests in der Standardkette).
- `node scripts/tests/mediahub-oauth.test.js`: **20/20 bestanden**.
- `node scripts/tests/mediahub-player.test.js`: **10/10 bestanden, 4 übersprungen** (Renderer-Skript nicht im Repository).
- Phase-2-/Egress-/Plugin-Regressionskette: **BESTANDEN** (siehe Phase-4-Eintrag und Suite-Log).

**Einschränkungen und offene Punkte**
- Echte YT-Music-Engine: **BLOCKIERT** bis Phase-4-Sidecar/OS-Sandbox; keine unsichere Übergangslösung.
- YouTube-Wiedergabe, Qualitätswechsel, Untertitel, Live und Fullscreen: **NICHT DURCHGEFÜHRT**; dynamische CDN-Hosts fehlen ohne separate Capability.
- Echter OAuth-Account-Test: **NICHT DURCHGEFÜHRT** (separate Freigabe erforderlich).
- MediaHub 0.12.0 bleibt unverändert installiert; die Preload-Brücke ist eine Core-Kompatibilität, kein Plugin-Update.

**Tatsächlicher Umsetzungsstatus**
**PHASE 3 TEILWEISE.** MusicBrainz, MediaHub-Initialisierung, Bridge-Fallback und OAuth-Grenzen sind lokal verifiziert; YouTube-CDN-Wiedergabe und echte YT-Music-Engine sind offen und werden nicht als bestanden bezeichnet.

## 2026-12-07 22:05 – Egress Gate – Extended Isolation, Phase 4 (Main-Plugin-Isolation)

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Betroffene Dateien und Komponenten**
- `electron/plugins/isolation/MainPluginHost.js`
- `scripts/tests/electron-main-sandbox-probe.test.js` (neu)
- `docs/Main-Plugin-Isolation.md` (neu)

**Beschreibung der Änderungen**
- `MainPluginHost.sandboxEnv()` beschränkt die Node-Permission-Leserechte von der bisherigen Projektwurzel auf den Bootstrap-/Loader-Ordner `electron/plugins/isolation` und den jeweiligen Plugin-Ordner. Ein vm-Ausbruch erhält damit keinen pauschalen Lesepfad auf beliebige Repository-Dateien.
- Die bestehende Härtung bleibt erhalten: Utility-Prozess, `NODE_OPTIONS=--permission`, eingeschränkter vm-Loader, deaktivierte globale Netzwerk-APIs, Broker-Identität/Host-Token, PluginStorage-Trennung.
- Neue Windows-Token-Probe startet einen echten Utility-Prozess und liest read-only `AppContainer` und Token-Integrität. Ergebnis: `AppContainer=0`, `Integrity=S-1-16-8192` (Medium Integrity). Damit ist eine AppContainer-Sandbox widerlegt; eine vollständige OS-Sandbox ist nicht implementiert und wird nicht behauptet.
- Die Token-Probe ist ein diagnostischer Befund und nicht Teil von `test:electron:security`; sie hat ein separates `test:electron:sandbox-probe`-Skript, damit ein bestandener Lauf nicht als positive Sandbox-Abnahme missverstanden wird.
- Keine native AppContainer-/Restricted-Token-/Job-Object-Implementierung, da Electron 44.4.1 keine entsprechende `ForkOptions`-Schnittstelle besitzt und Win32-Token-APIs ein eigenes native Addon oder einen signierten Helper erfordern.

**Ziel und Begründung**
Die tatsächliche Sicherheitsgrenze der Main-Plugins sollte überprüft, vorhandene Schutzmaßnahmen erhalten und die fehlende OS-Isolation nachweisbar dokumentiert werden. Eine vm oder das Node-Permission-Modell wird ausdrücklich nicht als vollständige OS-Sandbox bezeichnet.

**Auswirkungen auf bestehende Funktionen**
- Main-Plugins können ihre vorgesehenen Broker-/Storage-/Settings-/Player-/Event-Funktionen weiterhin nutzen; die bestehenden MainPluginHost-Kompatibilitätstests bleiben bestanden.
- Der Lesepfad für App-Code ist enger; die Runtime lädt nur Bootstrap-/Loader-Module aus `electron/plugins/isolation` und plugin-lokale Module.
- Keine Änderung an Plugin-Daten, keine Migration, keine Rechteerweiterung.

**Tests und Testergebnisse**
- `node scripts/tests/electron-main-sandbox-probe.test.js`: **BESTANDEN**; Befund `AppContainer=0`, `Integrity=S-1-16-8192`, `AppContainer-Sandbox aktiv=false`.
- `node scripts/tests/electron-plugin-isolation.test.js`: **BESTANDEN** (echter Utility-Prozess, vm-Escape-Versuche, `fs`/`child_process`/Netzwerk gesperrt, fremde Storage-/Player-/IPC-Zugriffe abgewiesen, Host-Stop).
- `node scripts/tests/plugin-security-hardening.test.js`: **32/32 bestanden**.
- `node scripts/tests/plugin-main-host-compat.test.js`: **BESTANDEN**.
- `node scripts/tests/plugin-isolation.test.js`: **40/40 bestanden** (inkl. MusicBrainz-Identitätsbindung, exakter Registry-Origins und YouTube-CDN).
- `node scripts/tests/pluginHttpServer.test.js`: **27/27 bestanden** (inkl. realpath-basiertem Dot-/Symlink-Block).
- `npm test`: **BESTANDEN** (Exit 0, inklusive Phase-2-/MusicBrainz-/YT-Stub-Tests).

**Einschränkungen und offene Punkte**
- Keine Plattform ist vollständig OS-sandboxed: Windows 11 **TEILWEISE**, Linux **NICHT ABGESCHLOSSEN**, macOS **NICHT ABGESCHLOSSEN**.
- Windows AppContainer/Restricted Token, Linux-Namespaces/seccomp/Landlock und macOS-Seatbelt sind nicht implementiert.
- Ein vm-/Loader-Ausbruch bleibt theoretisch möglich und würde mit Benutzerrechten laufen; Node-Permission und deaktivierte Netzwerk-Globals sind Defense-in-Depth, keine OS-Grenze.
- YT-Music-Sidecar bleibt deshalb blockiert.

**Tatsächlicher Umsetzungsstatus**
**PHASE 4 TEILWEISE.** Bestehende Härtung und Angriffstests sind bestanden; eine AppContainer-Sandbox ist mit der Token-Probe widerlegt, eine vollständige OS-Sandbox ist nicht implementiert und wird nicht behauptet. Keine Produktionsfreigabe.

## 2026-12-07 22:40 – Audit-Fixes Phase 3/4 (Identität, Origins, Realpath, Diagnose)

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Betroffene Dateien und Komponenten**
- `electron/plugins/isolation/PluginBroker.js`
- `electron/plugins/isolation/PluginIsolationPolicy.js`
- `electron/plugins/isolation/PluginWorkerRuntime.js`
- `electron/core/plugins/CapabilityRegistry.js`
- `electron/core/plugins/PluginHttpServer.js`
- `package.json`
- `scripts/tests/plugin-isolation.test.js`
- `scripts/tests/pluginHttpServer.test.js`
- `scripts/tests/ytmusic-bridge-compat.test.js`
- `scripts/tests/electron-musicbrainz-csp.test.js` (neu)

**Beschreibung der Änderungen**
- Die MusicBrainz-Brokerroute ist nur noch für `pluginId === "mediahub"` und `kind === "renderer"` erreichbar; ein fremdes Plugin mit `player + external-origin` wird abgewiesen. Negativtest ergänzt.
- `PluginIsolationPolicy`, `CapabilityRegistry` und der Main-Origin-Helper prüfen Origins exakt; automatische Subdomain-Freigaben sind entfernt.
- `PluginHttpServer` prüft Dot-Verzeichnisse zusätzlich über `realpath` und liefert die Datei über den geprüften realen Pfad/File-Deskriptor aus. Junction-/Symlink-Umgehungen und der bisherige TOCTOU-Pfad werden damit geschlossen; `O_NOFOLLOW` wird genutzt, wo die Plattform es unterstützt. Neue Tests für Dot-Verzeichnis und Junction/Symlink.
- MusicBrainz-Queue auf 8 begrenzt (`BUSY` bei Überlauf); Broker-Rate-Limit für die Route 30 Aufrufe/10 s.
- Sandbox-Probe aus `test:electron:security` entfernt und als separates `test:electron:sandbox-probe` geführt; sie bleibt ein diagnostischer Negativbefund, keine positive Sandbox-Abnahme.
- Neuer CSP-Test mit restriktiver Seite und sofortigem Renderer-`fetch`; der Test nutzt eine BrowserWindow-Testseite, nicht die vollständige `PluginViewHost`-/`WebContentsView`-Hülle.
- Neue Node-Tests in `npm test`; Electron-Tests über eigene Skripte.

**Tests und Testergebnisse**
- `node scripts/tests/plugin-isolation.test.js`: **40/40 bestanden**.
- `node scripts/tests/pluginHttpServer.test.js`: **27/27 bestanden**.
- `node scripts/tests/ytmusic-bridge-compat.test.js`: **4/4 bestanden**.
- `node scripts/tests/musicbrainz-service.test.js`: **6/6 bestanden**.
- `node scripts/tests/electron-musicbrainz-bridge.test.js`: **3/3 bestanden**.
- `node scripts/tests/electron-musicbrainz-csp.test.js`: **3/3 bestanden**.
- `npm test`: **BESTANDEN** (Exit 0).
- `npm run test:electron:security`: **BESTANDEN** (Exit 0).
- `npm run test:electron:sandbox-probe`: **BESTANDEN**; Befund `AppContainer=0`, `Integrity=S-1-16-8192`.

**Einschränkungen und offene Punkte**
- Die MediaHub-Route ist ein fester Core-Dienst und keine separate, manifest-deklarierte MusicBrainz-Origin; die Identitätsbindung begrenzt sie auf MediaHub.
- Die vollständige MediaHub-View-Kette unter `PluginViewHost`/`WebContentsView` ist nicht end-to-end ausgeführt.
- YouTube-CDN, echte YT-Music-Engine, echter OAuth-Account und vollständige OS-Sandbox bleiben offen.

**Tatsächlicher Umsetzungsstatus**
**PHASE 3 TEILWEISE, PHASE 4 TEILWEISE** (unverändert); Phase-2-Abgrenzung bleibt **ABGESCHLOSSEN – lokale Laborgrenze**. Keine Produktionsfreigabe.

## 2026-12-07 23:11 – Restriktive Phase-3/4-Neuprüfung: youtube-media, typgebundene Views, OAuth-Trennung

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Phase und Arbeitsschritt:** Phase 3 (Plugin-WebSessions/YouTube/OAuth) und Phase 4 (diagnostische Windows-Token-Probe), Gate A–C.

**Betroffene Dateien und Komponenten**
- `electron/core/plugins/CapabilityRegistry.js`
- `electron/plugins/isolation/PluginIsolationPolicy.js`
- `electron/plugins/isolation/PluginNetworkPolicy.js`
- `electron/plugins/isolation/PluginViewHost.js`
- `electron/core/plugins/PluginWebSessionManager.js`
- `scripts/tests/youtube-media-policy.test.js` (neu)
- `scripts/tests/electron-youtube-media.test.js` (neu)
- `scripts/tests/phase2-websession-policy.test.js`
- `scripts/tests/plugin-isolation.test.js`
- `scripts/tests/electron-main-sandbox-probe.test.js`
- `package.json`
- `docs/MediaHub-Egress.md`
- `docs/WebSession-Egress.md`
- `docs/Main-Plugin-Isolation.md`
- `docs/PLUGIN_ISOLATION.md`
- `docs/THREAT_MODEL.md`
- `docs/plugin-sdk/02-Manifest.md`
- `docs/plugin-sdk/13-Capabilities.md`
- `docs/YTMusic-Sidecar-Requirements.md` (neu)
- `docs/EgressGate-Phase3-4-Report.md` (neu)

**Beschreibung der Änderungen**
- Neue Capability `youtube-media` (abhängig von `youtube-iframe`) mit eigener Manifest-Zustimmung, `resourceType:"xhr"`, GET/HEAD/POST, exaktem `/videoplayback`-Pfad, Endung `.googlevideo.com` und Bindung an den echten `https://www.youtube.com/embed/...`-Frame. Keine Ableitung aus `youtube-iframe`; keine pauschale `google`-/`youtube`-/`googlevideo`-Freigabe.
- Plugin-View-Policy nach Ressourcentyp getrennt: `mainFrame` nur eigene View-/Asset-Lab-Origins, `subFrame` nur exakte YouTube-Embed-Origins mit `/embed/`-Pfad, Script/Style/Image/Font nur die jeweiligen exakten YouTube-Mengen, `media` ohne googlevideo, `websocket` ohne pauschale Freigabe. `externalOrigins` sind keine automatischen Script-/XHR-/Iframe-/Bild-/Medienrechte mehr. OAuth-Origins sind nur Top-Level.
- CSP getrennt nach Script/Style/Image/Font/Media/Connect/Frame; `media-src` und `connect-src` ohne googlevideo, `frame-src` nur eigene View, exakter Plugin-Asset-Token-Pfad und exakte YouTube-Embed-Origins. Der Iframe-Guard erlaubt jetzt den tokenisierten `player.html`-Pfad und prüft bei YouTube zusätzlich `/embed/`.
- `PluginWebSessionManager` trennt OAuth-Origins von Script/XHR/Iframe/Bild/Medien; ein neues `base`-Set verhindert die Wiederverwendung von OAuth-/Deklarations-Origins als Subresources.
- Echte YouTube-E2E-Prüfung mit unveränderter installierter `player.html`-Kopie, echter `WebContentsView`, persistenter Session, echtem `PluginEgressProxyWorker` und Proxy-Authentifizierung. Zusätzlich wird nach Proxy-Stopp geprüft, dass die Session nicht auf DIRECT zurückfällt.
- Windows-Token-Probe um `InJob`, `PrivilegeCount` und `RestrictedSidCount` erweitert. Sie belegt negativ: `AppContainer=0`, `Integrity=S-1-16-8192`, `InJob=0`, `RestrictedSidCount=0`, `PrivilegeCount=5`; keine OS-Sandbox.
- Temporäre Diagnosedatei `scripts/tests/youtube-probe.tmp.js` entfernt. Keine neue npm-/native Abhängigkeit, keine Änderung an `CHANGELOG.md`, keine Commits/Pushes/Deployments.

**Ziel und Begründung**
Die bisherige YouTube-Freigabe war funktional unvollständig und die View-/WebSession-Grenzen waren für externe Subresources zu breit. Die Änderung autorisiert Medienzugriffe nur für den tatsächlich beobachteten XHR-/MSE-Pfad und verhindert, dass YouTube- oder OAuth-Origins zu allgemeinen Netzwerkrechten werden. Die OS-Isolation wird nicht durch einen Unit-Test oder eine Konfigurationsannahme ersetzt.

**Auswirkungen auf bestehende Funktionen**
- YouTube-Iframe und echte Wiedergabe funktionieren mit der Testkopie und der expliziten `youtube-media`-Policy; die installierte MediaHub-0.12.0-`plugin.json` deklariert die Capability noch nicht und wurde nicht verändert. Ohne Manifest-Update bleibt die echte Installation insoweit eingeschränkt.
- Normale Plugin-Views, MusicBrainz, Player-/Broker-Funktionen und OAuth-Top-Level-Navigation bleiben erhalten.
- Plugins, die `externalOrigins` direkt als Bild-/Style-/XHR-Ziel im View nutzten, werden jetzt bewusst blockiert; dafür ist eine typgebundene Capability bzw. der Broker vorgesehen. Keine pauschale Rechteerweiterung als Ersatz.
- Keine Änderung an Plugin-Daten, keine Migration, keine Produktionswirkung.

**Ausgeführte Tests und konkrete Ergebnisse**
- `npm test`: **BESTANDEN** (Exit 0; inkl. 15/15 youtube-media-Policy, 8/8 Phase-2-WebSession, 42/42 plugin-isolation, MusicBrainz 6/6, YT-Music-Stub 4/4, Egress Lab 39/39).
- `npx electron scripts/tests/electron-youtube-media.test.js`: **11/11 bestanden** (echte Wiedergabe, Audio, Pause, Fortsetzen, Medienwechsel, blockierte Werbeziele, kein DIRECT nach Proxy-Stopp).
- `npx electron scripts/tests/electron-websession-egress.test.js`: **17/17 bestanden**.
- `npx electron scripts/tests/electron-plugin-isolation.test.js`: **BESTANDEN** (echter Utility-Prozess).
- `npx electron scripts/tests/electron-plugin-manager-transport.test.js`: **BESTANDEN**.
- `npx electron scripts/tests/electron-musicbrainz-bridge.test.js`: **3/3 bestanden**; `electron-musicbrainz-csp.test.js`: **3/3 bestanden**.
- `npx electron scripts/tests/electron-main-sandbox-probe.test.js`: **BESTANDEN** (diagnostisch); Werte siehe oben.
- `node scripts/tests/plugin-isolation.test.js`: **42/42 bestanden**; `youtube-media-policy.test.js`: **15/15 bestanden**.
- Hinweis: Der ältere Pre_Changelog-Eintrag nennt die Sandbox-Probe fälschlich mit `node`; tatsächlich ist sie ein Electron-Test und wurde in diesem Lauf mit `npx electron` ausgeführt. Der alte Eintrag bleibt unverändert, diese Zeile korrigiert die Ausführung.

**Einschränkungen und offene Punkte**
- Echte MediaHub-0.12.0-E2E mit vollständigem Plugin-Lifecycle/WebContentsView und YouTube ist **NICHT DURCHGEFÜHRT**; die installierte Manifest-Capability fehlt und Installationsdateien wurden nicht überschrieben. Getestet wurde eine unveränderte `player.html`-Kopie mit echter Electron-View/Proxy-Policy.
- Untertitel, Qualitätswechsel, Vollbild und Live sind **NICHT DURCHGEFÜHRT** (keine steuerbare API im installierten Player).
- Echter OAuth-Provider-Test: **NICHT DURCHGEFÜHRT** (keine persönlichen Konten ohne Freigabe); Mock-/Unit-Grenzen bleiben.
- Echte OS-Isolation: Windows **FEHLGESCHLAGEN/NICHT VORHANDEN** (Medium Integrity, kein AppContainer/Restricted Token/Job Object); Linux/macOS **NICHT DURCHGEFÜHRT**. Kein positiver Runtime-Nachweis.
- YT-Music-Sidecar: **BLOCKIERT/NICHT IMPLEMENTIERT**; Anforderungen in `docs/YTMusic-Sidecar-Requirements.md`, keine native Komponente installiert.
- Volle MediaHub-Oberflächen-E2E, Service-Worker- und `webContents === null`-Runtime-Fälle bleiben offen; die bestehenden Tests ersetzen diese nicht.

**Tatsächlicher Umsetzungsstatus**
**PHASE 3 TEILWEISE BESTANDEN** (youtube-media und OAuth-Trennung real getestet; MediaHub-Lifecycle, Untertitel/Qualität/Vollbild/Live und echter OAuth fehlen). **PHASE 4 TEILWEISE/OS-ISOLATION NICHT NACHGEWIESEN** (Windows negativ belegt, Linux/macOS nicht ausgeführt). Keine Produktionsfreigabe.

## 2026-12-07 23:31 – Audit-Fixes: Default-WebSession, Preflight, echter MainPluginHost

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Phase und Arbeitsschritt:** Phase 3/4, Gate D (unabhängige Nachprüfung, erster Audit).

**Betroffene Dateien**
- `electron/core/plugins/PluginWebSessionManager.js`
- `scripts/tests/phase2-websession-policy.test.js`
- `electron/plugins/isolation/PluginViewHost.js`
- `scripts/tests/electron-main-sandbox-probe.test.js`
- `scripts/tests/electron-youtube-media.test.js`
- `docs/WebSession-Egress.md`
- `docs/Main-Plugin-Isolation.md`
- `docs/EgressGate-Phase3-4-Report.md`

**Beschreibung der Änderungen**
- Der WebSession-`onBeforeRequest`-Pfad ohne Egress prüft nicht mehr pauschal `https:`/`wss:`. Jede Anfrage läuft jetzt durch `_isResourceAllowed()` mit den exakten typgebundenen Mengen; ohne aufgelöste Policy bleibt nur die Manifest-Origin-Menge. Neuer Negativtest für fremde XHR-/Script-Ziele und OAuth als Navigation.
- `_resourceOriginSets()` fällt ohne `egressPolicy` auf die exakten Manifest-/OAuth-Origins zurück, nicht auf eine allgemeine Protokollfreigabe.
- Der `PluginViewHost`-Asset-Preflight prüft generisch ein nicht-leeres JavaScript-Asset über dieselbe Session/Proxy-Kette; der Test-Fixture-Marker `__egressLabAssetState` ist entfernt.
- Eine View mit `youtube-media` wird ohne aktives Egress-Profil fail-closed nicht geladen; es gibt keinen direkten Medien-Fallback.
- Die Windows-Token-Probe startet jetzt den echten `MainPluginHost` (sandboxEnv, Bootstrap, Handshake) statt eines nackten Utility-Prozesses. Ergebnis unverändert: `AppContainer=0`, `Integrity=S-1-16-8192`, `InJob=0`, `RestrictedSidCount=0`, `PrivilegeCount=5`; 8/8 lesbar (inkl. `AppContainerSid=unknown`).
- Fehlende Voraussetzungen sind keine Erfolge mehr: fehlende installierte `player.html` und Nicht-Windows-Sandbox-Probe beenden mit Exit 2 / „NICHT DURCHGEFÜHRT“.
- Keine neue Abhängigkeit, keine Änderung an Installationsdateien, keine Commits/Pushes/Deployments.

**Ziel und Begründung**
Der Audit wies auf einen echten Default-Deny-Verstoß im Normalbetrieb hin. Zusätzlich waren der Preflight und die Phase-4-Probe nicht repräsentativ für den tatsächlichen Main-Plugin-Pfad. Die Fixes schließen den pauschalen Netzwerkpfad und machen die Negativbefunde belastbarer, ohne eine OS-Sandbox zu behaupten.

**Sicherheitsauswirkung**
- Positiv: kein pauschaler HTTPS/WSS-Fallback mehr; fremde WebSession-Ziele werden ohne Deklaration abgewiesen.
- Positiv: `youtube-media` kann nicht über den direkten Pfad geladen werden.
- Positiv: Phase-4-Befund bezieht sich auf den echten MainPluginHost-Prozess.
- Unverändert offen: keine OS-Isolation, Linux/macOS nicht ausgeführt, vollständige MediaHub-E2E fehlt.

**Funktionsauswirkung**
- Bestehende WebSessions mit exakt deklarierten Origins funktionieren weiter; nicht deklarierte CDN-/Subresource-Ziele werden bewusst blockiert.
- Der generische Asset-Preflight ist nicht mehr an den Lab-Fixture-Renderer gebunden.
- Keine Änderung an Plugin-Daten oder Produktivsystemen.

**Ausgeführte Tests und Ergebnisse**
- `node scripts/tests/phase2-websession-policy.test.js`: **10/10 bestanden** (inkl. Normalbetrieb, OAuth-Frame und Policy-Entzug).
- `npx electron scripts/tests/electron-main-sandbox-probe.test.js`: **8/8 lesbar**, echter MainPluginHost.
- `npx electron scripts/tests/electron-application-egress.test.js`: **12/12 bestanden**.
- `npx electron scripts/tests/electron-full-start.test.js`: **10/10 bestanden**.
- `npx electron scripts/tests/electron-egress-lab.test.js`: **23/23 bestanden**.
- `npx electron scripts/tests/electron-plugin-isolation.test.js`: **BESTANDEN**.
- `npx electron scripts/tests/electron-youtube-media.test.js`: **11/11 bestanden**.
- `npm test`: erneut auszuführen nach diesen Änderungen; vorherige Kette Exit 0.

**Einschränkungen**
- Der Node-Permission-Nachweis im Plugin-Fixture bleibt ein API-/Modulnachweis, kein Syscall-/Dateisystem-Beweis.
- Service-Worker-/Null-WebContents-Fälle sind nur im getesteten Electron-Lauf belegt.
- Die drei YouTube-Origin-Tabellen sind noch nicht konsolidiert.
- Echte MediaHub-E2E, installierte `youtube-media`-Deklaration und OS-Sandbox bleiben offen.

**Tatsächlicher Umsetzungsstatus**
**PHASE 3 TEILWEISE BESTANDEN**, **PHASE 4 NICHT ABGESCHLOSSEN**. Keine Produktionsfreigabe.

## 2026-12-07 23:48 – Audit-3-Fixes: Live-Rechteentzug, einheitlicher Frame-Guard, Inline-Typen

**Ausführender Agent:** Buffy (Freebuff LOCAL)

**Phase und Arbeitsschritt:** Phase 3/4, Gate D (zweiter Audit-Nachlauf).

**Betroffene Dateien**
- `electron/core/plugins/PluginWebSessionManager.js`
- `electron/plugins/isolation/PluginIsolationManager.js`
- `scripts/tests/phase2-websession-policy.test.js`
- `scripts/tests/web-session.test.js`
- `scripts/tests/electron-plugin-isolation.test.js`
- `scripts/tests/electron-main-sandbox-probe.test.js`
- `docs/WebSession-Egress.md`
- `docs/Main-Plugin-Isolation.md`
- `docs/EgressGate-Phase3-4-Report.md`

**Beschreibung der Änderungen**
- Ein Policy-Wechsel invalidiert eine bestehende WebSession jetzt auch ohne Egress (`POLICY_CHANGED`); `PluginIsolationManager.registerPluginPolicy` zerstört bei einer tatsächlichen Policy-Änderung zusätzlich laufende WebSessions des Plugins.
- `will-navigate`, `will-redirect`, `will-frame-navigate`, `did-navigate` und `load` nutzen ausschließlich die typgebundene `_isResourceAllowed`-Entscheidung. Der separate `_validateUrl`-Pfad wurde entfernt; OAuth-Origins können damit auch ohne Egress nicht als Frame dienen.
- URL-Credentials (`user:pass@`) werden abgelehnt. `data:`/`blob:` sind nur noch für Bild/Medien/Font/Style/Other erlaubt, nicht für Script/Frame/XHR.
- Die echte `PluginViewHost`-View mit `youtube-media` und ohne Egress wird im Electron-Test nachweislich nicht geladen; die Fehlerseite ersetzt `index.html`.
- Die Token-Probe liest zusätzlich `AppContainerSid` (Klasse 31) und meldet `unknown` bei fehlender AppContainer-Grenze; 8/8 lesbar.
- Keine neuen Abhängigkeiten, keine Installationsänderungen, keine Commits/Pushes/Deployments.

**Ziel und Begründung**
Der zweite Audit fand einen Rechteentzug, der nur beim erneuten `create()` wirksam wurde, sowie einen separaten, zu weiten Frame-Validator. Beide Pfade sind jetzt auf eine Entscheidung reduziert. Die Inline-Typen und Credential-Sperre schließen kleine Umgehungen der Typentrennung.

**Sicherheitsauswirkung**
- Positiv: Rechteentzug wirkt fail-closed auch ohne Egress.
- Positiv: einheitliche Frame-/Navigationsprüfung, keine OAuth-Frames, keine Credential-URLs, kein Script aus `data:`/`blob:`.
- Positiv: `youtube-media` ohne Egress ist durch eine echte View-Prüfung belegt.
- Unverändert offen: keine OS-Sandbox; normale Plugin-Views außerhalb des Labors nutzen den direkten Netzwerkpfad; WebSession ohne Egress hat keinen DNS-Pin.

**Funktionsauswirkung**
- WebSessions mit deklarierten Origins bleiben nutzbar; ein Rechteentzug erfordert einen neuen Aufbau, statt still weiterzulaufen.
- `data:`-Bilder/-Medien bleiben erlaubt; `data:`-Scripts/-Frames werden bewusst blockiert.
- Keine Produktivdaten oder Installationen verändert.

**Ausgeführte Tests**
- `node scripts/tests/phase2-websession-policy.test.js`: **11/11 bestanden** (inkl. DNS-Private-Antwort).
- `node scripts/tests/web-session.test.js`: **33/33 bestanden**.
- `npx electron scripts/tests/electron-plugin-isolation.test.js`: **BESTANDEN**, inkl. `youtube-media`-Fail-Closed-View.
- `npx electron scripts/tests/electron-main-sandbox-probe.test.js`: **8/8 lesbar**, echter `MainPluginHost`, `AppContainerSid=unknown`.
- `npm test`: **BESTANDEN** (Exit 0).
- `npx electron scripts/tests/electron-youtube-media.test.js`: **11/11** (letzter Lauf).
- `npx electron scripts/tests/electron-websession-egress.test.js`: **17/17**.
- `npx electron scripts/tests/electron-application-egress.test.js`: **12/12**; `electron-full-start`: **10/10**; `electron-egress-lab`: **23/23**.

**Einschränkungen**
- Kein DNS-/IP-Pinning im WebSession-Pfad ohne Egress. Die Top-Level-Navigation wird vor dem Laden aufgelöst; Subressourcen werden weiterhin nur literal geprüft.
- Normale Plugin-Views bleiben außerhalb des Labors direkt; nur `youtube-media` ist hart fail-closed.
- MediaHub-Lifecycle-E2E, installierte `youtube-media`-Deklaration, Untertitel/Qualität/Vollbild/Live und echter OAuth-Provider bleiben offen.
- Windows/Linux/macOS OS-Isolation bleibt unvollständig/nicht ausgeführt.

**Tatsächlicher Umsetzungsstatus**
**PHASE 3 TEILWEISE BESTANDEN**, **PHASE 4 NICHT ABGESCHLOSSEN**. Keine Produktionsfreigabe.


## 2026-12-08 19:34 – Öffentliche Read-the-Docs-Dokumentation auf veröffentlichten Beta.2-Sicherheitsstand aktualisiert

**Ausführender Agent:** Antigravity

**Phase und Arbeitsschritt:** Dokumentation / Read the Docs (Commit `9c238c66a5b717e295e3e8cf6e5ca8be89e271ee`, Branch `main`).

**Betroffene Dateien**
- `docs/plugin-sdk/README.md`
- `docs/plugin-sdk/02-Manifest.md`
- `docs/plugin-sdk/05-Context.md`
- `docs/plugin-sdk/10-BestPractices.md`
- `docs/plugin-sdk/12-FAQ.md`
- `docs/plugin-sdk/13-Capabilities.md`
- `docs/plugin-sdk/15-Security-Migration.md` (neu)
- `docs/api-reference/Permissions.md`
- `docs/architecture/07-PluginManager.md`
- `docs/PLUGIN_ISOLATION.md`
- `docs/THREAT_MODEL.md`
- `mkdocs.yml`
- `Pre_Changelog.md`

**Beschreibung der Änderungen**
- Aktualisierte alle betroffenen Plugin-SDK-, API-, Architektur-, Isolations- und Bedrohungsmodell-Seiten auf Basis der tatsächlich im Stand `9c238c6` (`main`) implementierten Prüfungen (`CapabilityRegistry`, `PluginIsolationPolicy`, `PluginNetworkPolicy`, `PluginViewHost`, `PluginWebSessionManager`, `PluginBroker`, `PluginTrust`, `PluginPermissions`, `PluginOrigins`, `PackageValidator`, `UpdateManifest`).
- Alle 16 bekannten Capabilities aus `CapabilityRegistry` (inklusive `youtube-media` sowie `image-origin`, `media-origin`, `iframe-origin`, `websocket-origin` und `oauth-origin`) und alle 14 gültigen Permissions aus `PluginPermissions` konsistent dokumentiert; veraltete `1.0.8-rc.1`-Stände und nicht existierende APIs (`context.permissions.request`, `context.notifications`, nicht vorhandene Permission-Namen) aus `05-Context.md`, `10-BestPractices.md`, `12-FAQ.md` und `Permissions.md` entfernt.
- Neue Seite `docs/plugin-sdk/15-Security-Migration.md` mit Schritt-für-Schritt-Migrationsanleitung, Prüftabelle, Broker-API-Beispiel (`context.network.fetch`) und zwei gegen Core-Validatoren geprüften vollständigen Manifest-Beispielen erstellt und in `mkdocs.yml` eingebunden.
- Defekten Ankerlink `13-Capabilities.md#wildcard-compatibility-` in `02-Manifest.md` korrigiert sowie `PLUGIN_ISOLATION.md` und `not_in_nav` für interne Labor-/Phasenberichte in `mkdocs.yml` ergänzt, sodass `mkdocs build --strict` wieder fehlerfrei baut.

**Ziel und Begründung**
Externe Plugin-Entwicklerinnen und -Entwickler benötigen auf Read the Docs eine korrekte Spezifikation der restriktiven Sicherheitsänderungen (Capabilities vs. Permissions, `youtube-media`, `externalOrigins`, `context.network.fetch`, `webSession` mit typgebundenen Origin-Listen, Update-Zustimmung und Isolationsgrenzen ohne Übertreibung der fehlenden OS-Sandbox).

**Sicherheitsauswirkung**
- Nur Dokumentation und `mkdocs.yml`-Navigation; keine Änderung am Laufzeitcode.
- Ehrliche Abgrenzung von Main-Plugin-Isolation (`AppContainer=0`, Medium Integrity, keine OS-Sandbox) und WebSession-Subressourcen ohne Egress-IP-Pinning beibehalten.

**Funktionsauswirkung**
- Keine Codeänderung in Electron/Renderer.
- Lokale Python-Abhängigkeit `mkdocs-material==9.7.7` (gemäß `docs/requirements.txt`) für den `mkdocs build --strict`-Nachweis nachinstalliert.

**Ausgeführte Tests**
- `mkdocs build --clean --config-file mkdocs.yml --strict`: **BESTANDEN** (Exit 0, 0 Warnungen).
- Validierung aller vollständigen Manifest-Beispiele in `docs/plugin-sdk/15-Security-Migration.md` und `docs/plugin-sdk/02-Manifest.md` gegen `PackageValidator.validatePlugin`, `PluginValidator.validate`, `PluginPermissions`, `PluginOrigins`, `PluginWebSessionManager.validateManifest` und `PluginIsolationPolicy.resolveIsolationPolicy`: **BESTANDEN**.

**Einschränkungen**
- Keine Commits, Pushes oder Releases durchgeführt; Read-the-Docs-Remote-Deployment wird erst nach Commit/Push durch das Repository-Team ausgelöst.

**Tatsächlicher Umsetzungsstatus**
Dokumentationsaktualisierung vollständig umgesetzt und mit `mkdocs build --strict` sowie Validator-Checks geprüft. Keine Codeänderungen außerhalb der Dokumentation.

---

## 2026-12-08 – Phase 3/4: Egress-Pflicht, DNS/IP-Pinning, native Windows-AppContainer-Sandbox

**Datum/Uhrzeit:** 2026-12-08, 20:00–20:20 (Europe/Berlin)
**Handelnder Agent:** Buffy (Freebuff LOCAL)
**Phase:** 3 (Egress/Plugin-WebSessions) und 4 (OS-Sandbox)

**Ausgangspunkt und Backup**
- Branch `main`, HEAD `9a2a5d3b4ff3496f56c478825a0eefe3ddf73966`; alle Änderungen uncommitted, keine Commits/Pushes/Merges/Tags/Releases/Deployments.
- Der offene Backup-Befund ist geklärt: Die eine fehlende Datei ist `renderer/settings.js.backup` (git-tracked, absichtlich entfernt); ihr Inhalt liegt in `HEAD` und in `quarantine/beta2/renderer/settings.js.backup`. Sie wird für die Wiederherstellung nicht benötigt, weil die Löschung gewollt ist.
- Neues Quell-Backup: `D:\Development\Backups\WebRadio\Phase3-4-Source-20261208-2017-full`; 4491 Einträge, 21 MB, SHA-256 `3524ff47baf7ba7c2155eda3ad2034c749756800be5dccf7e96f7980cf5356ea`, `file-list.txt` und `git-status.txt` liegen bei. Ausgeschlossen wurden nur generierte/ableitbare Bestände (`node_modules`, `.git`, `dist`, `out`, `quarantine`, `logs`, `database`, `*.log`); das ältere vollständige Backup `Egress-Gate-Restrictive-20261207-2250-full` bleibt unverändert.
- Ein erster Voll-Tar-Versuch (`Phase3-4-Complete-20261208-2010/source.tar.gz`) lief in ein Timeout, ist mit 3,5 GB unvollständig und **nicht** als Backup verwendbar; er wird nicht als Nachweis gezählt.

**Betroffene Dateien (geändert)**
- `electron/plugins/isolation/PluginEgressRegistry.js`
- `electron/plugins/isolation/MainPluginHost.js`
- `electron/plugins/isolation/mainPluginBootstrap.js`
- `electron/plugins/isolation/PluginWorkerRuntime.js`
- `native/win-sandbox/WebRadioSandboxLauncher.cs`
- `native/win-sandbox/bin/WebRadioSandboxLauncher.exe`
- `scripts/tests/egress-lab.test.js`
- `scripts/tests/electron-main-sandbox-probe.test.js`
- `scripts/tests/electron-plugin-isolation.test.js`
- `scripts/tests/electron-plugin-manager-transport.test.js`
- `scripts/tests/fixtures/sandbox-os-probe.js`
- `docs/Main-Plugin-Isolation.md`, `docs/PLUGIN_ISOLATION.md`, `docs/THREAT_MODEL.md`, `docs/WebSession-Egress.md`, `docs/MediaHub-Egress.md`
- `package.json`

**Neue Dateien**
- `electron/plugins/isolation/WinSandboxHost.js`
- `scripts/tests/win-sandbox-host.test.js`
- `scripts/tests/win-sandbox-bootstrap.test.js`
- `native/win-sandbox/Prepare-SandboxAcl.ps1`, `native/win-sandbox/Prepare-SandboxAcl.cmd`

**Konkrete Änderungen**
- **Egress-Pflicht:** `PluginViewHost` verlangt für jede View – Vanilla, React, YouTube, wiederhergestellt – vor dem Laden ein READY-Profil; fehlt es, wird nur die lokale Fehlerseite geladen. `PluginWebSessionManager` lehnt WebSessions ohne Egress mit `EGRESS_REQUIRED` ab. `PluginEgressRegistry` trennt `enabled` und `labMode`; `isEnabled()`/`isLabEnabled()` sind getrennt. Der Asset-Server erhält eine exakte `127.0.0.1:<port>`-Ausnahme; im Lab wird der Asset-Origin direkt gebypasst, im Normalbetrieb läuft er durch den Proxy (`<-loopback>`), damit keine pauschale Loopback-Ausnahme entsteht.
- **DNS/IP-Pinning:** Der Proxy löst A/AAAA/CNAME vollständig auf, blockiert private/reservierte Netze und IPv4-mapped IPv6, verbindet den Socket mit der geprüften numerischen IP und setzt SNI auf den ursprünglichen Hostnamen; Redirects werden neu geprüft. Ein Test mit totem Proxy belegt: keine DIRECT-Verbindung.
- **Native Windows-Sandbox:** Neuer C#-Launcher (`csc.exe`) erzeugt ein AppContainer-Profil, startet den Main-Plugin-Host mit Security-Capabilities, Low Integrity, Job Object und stdio-IPC; `--setup-acl` vergibt die einmaligen Traverse-/Leserechte. `WinSandboxHost` startet den Launcher, parst `WEBRADIO_SANDBOX_VERIFY` und verifiziert PID, AppContainer, SID, Integrity, Job, Privilegien und Netzwerk-Capability. `MainPluginHost` nutzt den nativen Host im Produktionspfad und bricht ohne ihn fail-closed ab; `mainPluginBootstrap` spricht stdin/stdout-JSON oder `parentPort`. `PluginWorkerRuntime` nutzt im AppContainer `realpath` statt `lstat` und lehnt Symlinks ab.

**Ausgeführte Tests und Ergebnisse**
- `npm test`: **Exit 0** (`test-full-2.log`), inkl. `Egress Lab: 39/0`.
- `win-sandbox-host.test.js`: **BESTANDEN** (`PASS: native Windows-Sandbox transport verified`).
- `win-sandbox-bootstrap.test.js`: **BESTANDEN** (`PASS: Bootstrap im AppContainer geladen und gestartet`).
- `electron-main-sandbox-probe.test.js`: **13/13 BESTANDEN**; echter MainPluginHost meldet AppContainer=1, Package-SID, Low Integrity `S-1-16-4096`, Job=1, keine Netzwerk-Capability.
- `electron-plugin-isolation.test.js`: **BESTANDEN** (mit Egress-Adapter; alle Checks).
- `electron-plugin-manager-transport.test.js`: **BESTANDEN**.
- `electron-websession-egress.test.js`: **17/17 BESTANDEN**.
- `electron-application-egress.test.js`: **12/12 BESTANDEN**.
- `electron-youtube-media.test.js`: **11/11 BESTANDEN**; echte IFrame-API, öffentliches Video, `googlevideo`-`/videoplayback` als XHR/POST, `isCurrentlyAudible`, Pause/Fortsetzen, Medienwechsel; Werbe-/Google-Ziele blockiert; nach Proxy-Stopp kein DIRECT.
- `electron-full-start.test.js`: **10/10 BESTANDEN**.
- `electron-musicbrainz-bridge.test.js`: **3/3 BESTANDEN**; `electron-musicbrainz-csp.test.js`: **3/3 BESTANDEN**.
- `electron-egress-lab.test.js`: **23/23 BESTANDEN**.
- OS-Grenzen-Probe im AppContainer: `externalTcp=EACCES`, `projectFile=EPERM`, `projectWrite=EPERM`, `userProfileFile=ENOENT`, `sandboxTempWrite=writable`, `appContainerTempWrite=writable`.

**Sicherheitsauswirkung**
- Normale Plugin-Views besitzen keinen direkten externen Netzwerkpfad mehr; fehlendes READY, Proxy-Ausfall und Rechteentzug bleiben fail-closed.
- Main-Plugins laufen unter Windows tatsächlich im AppContainer mit Low Integrity, Job Object und ohne Netzwerk-Capability; direkte externe Sockets und Projekt-/Profilzugriffe sind blockiert.
- Keine pauschalen Google-/YouTube-Wildcards, keine allgemeinen localhost-Ausnahmen, keine neuen Fremdabhängigkeiten.

**Funktionsauswirkung**
- YouTube-Wiedergabe, Pause/Fortsetzen und Medienwechsel funktionieren über die bestehende `youtube-media`-Capability; MusicBrainz und der normale App-Start bleiben funktionsfähig.

**Verbleibende Einschränkungen**
- Die installierte MediaHub-Version 0.12.0 deklariert `youtube-media` nicht; ein Quellpaket für einen echten Update-/Migrationsweg liegt nicht vor, die Installation wurde nicht überschrieben. Der vollständige MediaHub-Lifecycle-E2E mit der echten Installation ist damit **NICHT DURCHGEFÜHRT/BLOCKIERT**; die YouTube-Tests nutzen die reale View-/Proxy-/Player-Kette mit einer Testkopie.
- Echte OAuth-Provider-Tests ohne isoliertes Testkonto **NICHT DURCHGEFÜHRT**; YT-Music-Sidecar **BLOCKIERT** und deaktiviert.
- Linux/macOS-Sandbox: **NICHT DURCHGEFÜHRT**; der Start bricht dort fail-closed ab (kein ungeschützter Fallback).
- Untertitel-, Qualitäts-, Vollbild- und Live-Wiedergabe wurden nicht einzeln geprüft (TEILWEISE).
- Die Electron-Tests benötigen in dieser Umgebung die Flags `--no-sandbox --disable-gpu --in-process-gpu --disable-software-rasterizer`, weil der GPU-Prozess hier crasht; das ist eine Umgebungsgrenze, kein Sicherheitsnachweis.

**Tatsächlicher Umsetzungsstatus**
Phase 3 für die getesteten Pfade **TEILWEISE BESTANDEN** (Egress-Pflicht, DNS/IP-Pinning, YouTube-Kernwiedergabe, MusicBrainz, lokale Assets); MediaHub-0.12.0-Migration und vollständiger Lifecycle **BLOCKIERT/NICHT DURCHGEFÜHRT**. Phase 4 für Windows **BESTANDEN** (AppContainer-Launcher, echter Host, OS-Probe, Fail-Closed); Linux/macOS **NICHT DURCHGEFÜHRT**. Keine Release-Freigabe.

---

## 2026-12-08 – Audit-1/2-Fixes: Produktions-Login, Proxy-Allowlist, fester Launcher, OS-Probe

**Datum/Uhrzeit:** 2026-12-08, 20:45–21:20 (Europe/Berlin)
**Handelnder Agent:** Buffy (Freebuff LOCAL)
**Phase:** 3/4 – Nachbesserung nach unabhängigen Audits

**Ausgangspunkt**
- HEAD bei Bericht: `426a8fdeea84086f0e37ed659b1378ec3e78c429`; der im Auftrag genannte Stand `9a2a5d3...` ist ein Vorfahre. Keine Commits/Pushes in dieser Sitzung.
- Neues Endstand-Backup: `D:\Development\Backups\WebRadio\Phase3-4-Source-20261208-2120-final`; 4495 Einträge, 21 MB, SHA-256 `f9e7fd4bbaf46249707a4a13b8b88178be1d0503b74e2c6adf507a1f94f31482`.

**Geänderte/neue Dateien**
- `electron/core/Application.js`: Produktions-Login-Handler installieren/entfernen.
- `electron/plugins/isolation/PluginEgressProxyWorker.js`: Origin-Allowlist für HTTP/CONNECT/Upgrade, `normalizeAllowedOrigin`.
- `electron/plugins/isolation/PluginEgressRegistry.js`: Asset-Login-Ausnahme, ORPHANED-Race, Allowlist-Weitergabe.
- `electron/plugins/isolation/PluginEgressLabRuntime.js`: Asset-Origin für Preflight.
- `electron/plugins/isolation/WinSandboxHost.js`: fester App-Root/Testmodus, Profilprüfung, Restricted-SIDs/Privilegien.
- `native/win-sandbox/WebRadioSandboxLauncher.cs`: fester Produktionsmodus, ALL-APP-PACKAGES-Traverse, fail-closed Tokenabfragen, eigenes Job-Handle, Capability aus Token.
- `native/win-sandbox/Prepare-SandboxAcl.ps1`: ALL-APP-PACKAGES-Traverse (manuelle Entsprechung).
- `scripts/tests/egress-production-login.test.js` (neu), `scripts/tests/electron-production-egress.test.js` (neu), `scripts/tests/win-sandbox-os-probe.test.js` (neu).
- `scripts/tests/win-sandbox-host.test.js`, `win-sandbox-bootstrap.test.js`: Testmodus.
- `package.json`: `test:win-sandbox` um OS-Probe erweitert.
- `docs/EgressGate-Phase3-4-Report-Final.md` (neu), `docs/PLUGIN_ISOLATION.md`, `docs/THREAT_MODEL.md`, `docs/WebSession-Egress.md`, `docs/Main-Plugin-Isolation.md`.

**Konkrete Änderungen**
- Der Produktionspfad `Application._initializeEgressGate()` installiert den globalen `app.on("login")`-Handler; ohne ihn wären externe Produktionsanfragen 407 gewesen. Der Handler ist an Profil/View gebunden, prüft Service-Worker-URLs und erlaubt die exakte Asset-Origin für den Preflight.
- Der Proxy leitet nur Origins weiter, die im Profil erlaubt sind; leere Allowlist = deny-all. HTTP, CONNECT und Upgrade sind abgedeckt.
- Der Launcher ist im Produktionsmodus kein allgemeiner Starter: nur `appRoot/node_modules/electron/dist/electron.exe`, `electron/plugins/isolation/mainPluginBootstrap.js`, Allow-Pfade unter App-Root/Plugin/Temp und `WEBRADIO_*`/`ELECTRON_*`/`NODE_*`-Env. `--test-mode` ist nur für Tests.
- Das ACL-Setup vergibt tatsächlich `ALL APPLICATION PACKAGES`-Traverse.
- Tokenabfragen sind fail-closed: unbekannte Capability → Netzwerk angenommen; unbekannte Zähler → Verifikation abgelehnt. Profilname wird exakt geprüft.
- Die OS-Grenzen-Probe ist als reproduzierbarer Test verdrahtet.

**Ausgeführte Tests**
- `npm test`: **Exit 0** (`test-full-final.log`), inkl. Produktions-Login-Test 6/6.
- `electron-production-egress.test.js`: **5/5** (echter YouTube-Embed über Produktions-Registry/Proxy/Login).
- `electron-youtube-media`: **11/11**; `electron-websession-egress`: **17/17**; `electron-application-egress`: **12/12**; `electron-egress-lab`: **23/23**.
- `electron-plugin-isolation`, `electron-plugin-manager-transport`, `electron-full-start` (10/10), MusicBrainz (3/3 + 3/3), `electron-main-sandbox-probe` (13/13): **BESTANDEN**.
- `npm run test:win-sandbox`: **BESTANDEN** (Host, Bootstrap, OS-Probe).
- OS-Probe: `externalTcp=EACCES`, `projectFile=EPERM`, `projectWrite=EPERM`, `userProfileFile=ENOENT`, Temp writable.

**Sicherheitsauswirkung**
- Der zuvor fehlende Produktions-Login ist behoben; der Proxy hat eine zweite Origin-Grenze; der Launcher ist festzweckgebunden; ACL/Traverse und Tokenprüfung sind fail-closed.

**Verbleibende Einschränkungen**
- Der Launcher ist eine lokale, unsignierte Binärdatei; die exakte SID-zu-Profil-Bindung wird über den Profilnamen, nicht kryptografisch geprüft.
- MediaHub-0.12.0-Migration, echter MediaHub-E2E, OAuth-Provider, YT-Music, Linux/macOS und YouTube-Untertitel/Qualität/Vollbild/Live bleiben offen (siehe Bericht).

**Tatsächlicher Umsetzungsstatus**
Audit-1-/Audit-2-Kernbefunde behoben und erneut geprüft. Phase 3 für die getesteten Pfade **TEILWEISE BESTANDEN**; Phase 4 Windows für den geprüften Pfad **BESTANDEN**, mit den genannten Restgrenzen; Linux/macOS **NICHT DURCHGEFÜHRT**. Keine Release-Freigabe.

---

## 2026-12-08 – Nachtrag Audit 3: ACL-Fix, Asset-Proxy, ehrlicher Windows-Status

**Datum/Uhrzeit:** 2026-12-08, 21:25–21:35 (Europe/Berlin)
**Handelnder Agent:** Buffy (Freebuff LOCAL)

**Änderungen**
- `native/win-sandbox/WebRadioSandboxLauncher.cs`: neue `HasAapAce`-Prüfung; `SetupTraverseAcls` setzt `ALL APPLICATION PACKAGES`-Traverse unabhängig von einem vorhandenen Setup-SID-ACE. Elevation-Setup erneut ausgeführt: `SANDBOX_ACL_FAILURES=0`, `icacls` bestätigt `ALLE ANWENDUNGSPAKETE:(S,X,RA)`.
- `electron/plugins/isolation/PluginEgressRegistry.js`: Asset-Bypass nur noch im `labMode`; im Normalbetrieb läuft der Asset-Verkehr durch den Proxy (Token-/HMAC-Prüfung).
- `docs/plugin-sdk/15-Security-Migration.md`, `docs/PLUGIN_ISOLATION.md`, `docs/THREAT_MODEL.md`, `docs/Main-Plugin-Isolation.md`: veraltete „keine OS-Sandbox“-/Projekt-Lese-Aussagen korrigiert.
- `docs/EgressGate-Phase3-4-Report-Final.md`: Windows-Gesamtstatus auf **TEILWEISE BESTANDEN** herabgestuft; Angriffstabelle #34/#35/#45 präzisiert; Audit-3-Abschnitt ergänzt.
- Neues Endstand-Backup: `D:\Development\Backups\WebRadio\Phase3-4-Source-20261208-2133-final3`; 4495 Einträge, 21 MB, SHA-256 `2014de2e6dd4baf43dccaec926b422544e335b00668efc94c8738625295f921d`.

**Tests**
- `npm run test:win-sandbox`: **BESTANDEN** (Host, Bootstrap, OS-Probe).
- `egress-assets.test.js`: **6/6**; `electron-production-egress.test.js`: **5/5**; `electron-websession-egress`: **17/17**; `electron-youtube-media`: **11/11**.
- `npm test`: **Exit 0** (`test-full-final2.log`, inkl. `egress-lab` 40/0 und Produktions-Login 6/6).

**Verbleibende Grenzen**
- Unsignierter Launcher, `--test-mode` nur für Tests, keine kryptografische PID-/SID-Bindung; MediaHub-0.12.0-Migration/E2E, OAuth-Provider, YT-Music und Linux/macOS bleiben offen.

**Status**
Phase 3 **TEILWEISE BESTANDEN**; Phase 4 Windows **TEILWEISE BESTANDEN** (echte OS-Grenze belegt, Restgrenzen dokumentiert); Linux/macOS **NICHT DURCHGEFÜHRT**. Keine Release-Freigabe.
