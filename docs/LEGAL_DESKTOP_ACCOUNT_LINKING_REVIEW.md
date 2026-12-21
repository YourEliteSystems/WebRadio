# Rechtliche Prüfung: Desktop-Kontoverknüpfung und Datenschutz

**Status:** `TECHNISCH GEPRÜFT – RECHTLICHE FREIGABE AUSSTEHEND`

**Stand:** 21.12.2026

Dieses Dokument ist eine technische Bestandsaufnahme und ein
Änderungsvorschlag. Es ist keine Rechtsberatung und keine rechtliche Freigabe.
Die finale Fassung muss von der zuständigen verantwortlichen Person rechtlich
geprüft und freigegeben werden. Eine technische Prüfung ersetzt diese Freigabe
nicht.

## 1. Geprüfter Stand

- Desktop: Branch `release/1.0.8-rc.2`, Ausgangsstand `d180fafc1bf634c6d1abe842b79e7a243ecfa2bc`
  (Änderungen aus diesem Auftrag siehe `Pre_Changelog.md`).
- Website: Branch `fix/integration-db-close` auf Basis `master`
  `058ed9ec46dd570be2b5dc5883f0db3c1865b394`, Commit
  `de238238449f1adf3c0c4ee01dbb5261ca30252e` (C1, nur Test-Teardown).
- Veröffentlichte Datenschutzerklärung auf der Produktionswebsite
  (`/de/datenschutz`, HTTP 200): gespeichertes `LegalDocument` mit Stand
  `31.10.2026`; enthält Platzhalter wie `[Vollständiger Anbietername]`,
  `[Kontakt-E-Mail]`, `[Name des Hosting-Anbieters]` und keine Abschnitte zu
  Desktop-Kontoverknüpfung, Reauth, Tokens oder Gerätewiderruf.
- Im Code vorhandene Fassung (`privacySections` in `src/lib/legal.ts`) enthält
  die Abschnitte zu Reauth-Cookie, Desktop-Verknüpfung, Token-Hashes,
  Aufbewahrung und Widerruf. Sie ist jedoch nicht als
  `LegalDocument` (Typ `DATENSCHUTZ`) veröffentlicht.
- Desktop-Entwurf `docs/PRIVACY.md` enthält den Abschnitt „WebRadio-Konto und
  Kontoverknüpfung (opt-in)“, ist aber ausdrücklich rechtlich nicht
  freigegeben und war in Details unvollständig (siehe Abschnitt 3).
- Im Website-Repository verweist `docs/PRIVACY.md` auf
  `docs/LEGAL_DESKTOP_ACCOUNT_LINKING_REVIEW.md`; diese Datei fehlt dort.
  Dieses Dokument im Desktop-Repository kann als Grundlage für die Übernahme
  in das Website-Repository dienen.

## 2. Abgleich Implementierung / Datenschutztext

| Bereich | Implementierung (geprüft) | Bewertung für den Datenschutztext |
| --- | --- | --- |
| Zweck und Opt-in | Verknüpfung wird nur durch ausdrückliche Aktion in den Einstellungen gestartet; lokale Nutzung bleibt ohne Konto möglich. | Im Entwurf enthalten; klare Formulierung als freiwillige Einwilligung/ Vertragserfüllung rechtlich zu prüfen. |
| Ablauf | Systembrowser → Login → erneute Passwortbestätigung (Reauth) → Zustimmung → Loopback-Callback `http://127.0.0.1:<port>/callback` → Code-Tausch mit PKCE S256, öffentlicher Client `webradio-desktop`. | Im Entwurf enthalten. Kein Client-Secret, kein Passwort an die App. |
| Übertragene Gerätedaten | `device_name` (Standard „WebRadio Desktop (Windows)“), Plattform, App-Version, Geräte- und Sitzungskennung, Zeitstempel. Keine Hardware-Kennung, kein Hostname, keine MAC-Adresse; die Geräte-ID wird serverseitig erzeugt. | Im Entwurf ergänzt: ausdrücklich keine dauerhafte Hardware-Kennung. |
| Scope und Profildaten | Ausschließlich `account:read`: Anzeigename, Rolle, Geräteinformationen, Sitzungszeitpunkte. Keine E-Mail-Adresse, kein Passwort, keine Administrationsrechte. | Im Entwurf enthalten. |
| Reauth | Erneute Passwortbestätigung über die Website; kurzlebiges HMAC-signiertes Cookie (`webradio-reauth`, 10 Minuten), serverseitig an Session-Hash gebunden. | Nur im Website-Entwurf (`privacySections`) enthalten; in der veröffentlichten Fassung fehlt der Abschnitt. |
| Codes/Tokens | Autorisierungscode 60 s, einmalig; Access-Token 15 min; Refresh-Token 30 Tage Inaktivität / max. 90 Tage absolut; Tokens und Codes auf der Website nur als SHA-256-Hash; Audit-Details ohne Tokens/Codes/Verifier/States/Passwörter. | Im Website-Entwurf enthalten; in der veröffentlichten Fassung fehlt der Abschnitt. |
| Lokale Speicherung | `AccountTokenStore` schreibt ausschließlich per Electron `safeStorage` verschlüsselt nach `account/desktop-vault.json`. Gespeichert werden Access-/Refresh-Token, Ablaufzeiten, Scope, Verknüpfungszeitpunkt sowie zwischengespeicherte Profil- und Geräteinformationen (Anzeigename, Rolle, Geräte-ID/-Name/-Plattform/-App-Version, letzte Aktivität). Kein Klartext-Fallback; ohne sicheren Speicher (oder Linux `basic_text`) nur Sitzungsspeicher. Tokens bleiben im Main-Prozess. | Der bisherige Entwurf nannte nur Tokens. Ergänzt um die tatsächlich gespeicherten Metadaten und die Löschung beim Trennen. |
| Widerruf | Einzelgerät/alle Geräte unter `/account/security`, Trennen in der App (`POST /api/v1/desktop/revoke`, idempotent), Passwortänderung/-Reset, Sitzungswiderruf, Kontosperrung widerrufen die Desktop-Sitzung; lokale Tokens werden gelöscht. | Im Entwurf enthalten; Website-Funktion wurde in B1 geprüft. |
| Aufbewahrung/Löschung | Autorisierungsanfrage 10 min; Code 60 s; abgelaufene/widerrufene Geräte werden nach 30 Tagen bereinigt; Kontolöschung entfernt Verknüpfungsdaten per Cascade; Audit-Logs unterliegen der konfigurierten Aufbewahrung. Lokale Vault-Datei wird beim Trennen/Widerruf bzw. bei Erkennung eines widerrufenen Tokens gelöscht. | Konkretisiert; Fristen (insbesondere 30-Tage-Cleanup und Audit-Logs) sind rechtlich zu bestätigen. |
| Verantwortlichkeit/Kontakt | Website-Betreiber ist verantwortlich für Konto-, Verknüpfungs- und Serverdaten; die Desktop-App verarbeitet lokale Daten auf dem Gerät der nutzenden Person. | Im Desktop-Entwurf ergänzt; Kontakt- und Betroffenenrechte müssen vor Veröffentlichung mit den echten Betreiberangaben gefüllt werden. |

## 3. Konkrete Änderungsvorschläge

### 3.1 Desktop `docs/PRIVACY.md` (in diesem Auftrag als Entwurf ergänzt)

- **Abschnitt „Lokale Speicherung“:** ergänzt, dass die Vault-Datei neben Tokens
  auch Ablaufzeiten, Scope, Verknüpfungszeitpunkt und zwischengespeicherte
  Profil-/Geräteinformationen enthält, dass keine Hardware-Kennung erzeugt wird
  und dass E-Mail/Passwort nicht gespeichert werden. Löschung beim Trennen und
  Sitzungsspeicher-Fallback ohne sicheren Speicher sind genannt.
- **Neuer Abschnitt „Verantwortlichkeit, Kontakt und Betroffenenrechte“:**
  Rollenverteilung Website/Desktop, Verweis auf Impressum und
  Datenschutzkontakt der Website, Rechte nach Art. 15–21 DSGVO und
  Beschwerderecht. Die konkreten Kontaktdaten müssen vor Veröffentlichung aus
  den Betreiberangaben eingesetzt werden.
- **Kennzeichnung:** Der Abschnitt bleibt als rechtlich zu prüfender Entwurf
  markiert. Nach rechtlicher Freigabe ist die Kennzeichnung zu entfernen und
  die Fassung mit der veröffentlichten Website-Fassung abzugleichen.

### 3.2 Website: veröffentlichte Datenschutzerklärung

1. **Betreiber- und Anbieterangaben einsetzen:** Die in der Produktion
   sichtbaren Platzhalter (`[Vollständiger Anbietername]`, Anschrift,
   `[Kontakt-E-Mail]`, Hosting-/Datenbank-/Mail-Anbieter, Regionen,
   Aufbewahrungsfristen, `[Name und Anschrift der zuständigen
   Datenschutzaufsichtsbehörde]`, tatsächlich aktivierte Dienste) müssen aus
   den dafür vorgesehenen `LEGAL_*`-Variablen befüllt werden. Der
   Veröffentlichungsmechanismus prüft Inhalte auf Platzhalter
   (`findLegalContentProblems`); eine Veröffentlichung mit Platzhaltern ist zu
   verhindern.
2. **Neue `DATENSCHUTZ`-Fassung veröffentlichen:** Nach rechtlicher Freigabe
   die veröffentlichte `LegalDocument`-Fassung (Typ `DATENSCHUTZ`,
   Produktionsdatenbank) durch die aus `renderLegalTemplate('DATENSCHUTZ', …)`
   erzeugte Fassung ersetzen. Die alte Fassung (Stand 31.10.2026) hat Vorrang
   vor dem Code-Text und enthält die Abschnitte zu Reauth, Desktop-Verknüpfung,
   Tokens, Aufbewahrung und Widerruf nicht.
3. **Abschnitte, die rechtlich zu prüfen und dann zu veröffentlichen sind:**
   - Reauth-Cookie `webradio-reauth` (Zweck, 10 Minuten, Bindung an Session,
     Löschung/Nichtverlängerung), Audit-Log mit IP/User-Agent und
     Geräte-/Sitzungskennung (Aufbewahrung, Zweck, Sicherheitsinteresse),
   - Desktop-Kontoverknüpfung: Gerätename, Plattform, App-Version,
     Geräte-/Sitzungskennung, Zeitstempel, Scope `account:read`, Hashes von
     Codes/Tokens, Fristen 60 s / 15 min / 30 Tage / 90 Tage, Cleanup nach
     30 Tagen, Löschung mit dem Konto,
   - lokale Speicherung in der Desktop-App (`safeStorage`, kein Klartext,
     Sitzungsspeicher-Fallback, Löschung beim Trennen/Widerruf),
   - Widerrufswege und Rechtsgrundlagen (Art. 6 Abs. 1 lit. b DSGVO für die
     Bereitstellung, Art. 6 Abs. 1 lit. f DSGVO für Sicherheits- und
     Missbrauchsschutzmaßnahmen – rechtlich zu bestätigen),
   - Verantwortlicher, Kontakt und Betroffenenrechte (im Code-Entwurf bereits
     ansatzweise vorhanden; mit echten Daten zu füllen).
4. **Website-Repository:** `docs/PRIVACY.md` verweist auf ein fehlendes
   `docs/LEGAL_DESKTOP_ACCOUNT_LINKING_REVIEW.md`. Die Datei aus diesem
   Desktop-Repository übernehmen oder den Verweis korrigieren.

### 3.3 Freigabegrenze

- Die Veröffentlichung der neuen Datenschutzerklärung ist eine rechtliche und
  redaktionelle Entscheidung. In diesem Auftrag wurden keine
  Produktionsdatenbanken geändert, keine Migration ausgeführt und keine
  Veröffentlichung vorgenommen.
- Solange keine zuständige Person die finale Fassung freigegeben hat, bleibt
  der Status `TECHNISCH GEPRÜFT – RECHTLICHE FREIGABE AUSSTEHEND` und die
  rechtliche Freigabe `AUSSTEHEND`.
