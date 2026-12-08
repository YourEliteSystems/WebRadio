# WebRadio – Verbindliche KI-Projektrichtlinien

**Datei:** `PROJECT_AI_GUIDELINES.md`  
**Geltungsbereich:** Gesamtes WebRadio-Projekt  
**Priorität:** Verbindliche Projektvorgabe für alle beteiligten KI-Agenten und Entwickler

## 1. Grundsatz

Jede KI, die am WebRadio-Projekt arbeitet, muss diese Richtlinien beachten.

Vor Beginn jeder Arbeit sind diese Richtlinien und die relevanten Projektinformationen zu lesen.

Sie gelten dauerhaft und unabhängig davon, ob es sich um kleine Fehlerbehebungen, neue Funktionen, Sicherheitsverbesserungen, Refactorings oder größere Architekturänderungen handelt.

## 2. Verbindliche Änderungsdokumentation

Jede tatsächlich vorgenommene Projektänderung muss in `Pre_Changelog.md` dokumentiert werden.

Das gilt ausdrücklich auch für:
- Kleine Codekorrekturen
- Änderungen an bestehenden Funktionen
- Neue Funktionen
- Fehlerbehebungen
- Sicherheitsverbesserungen
- Abhängigkeiten und Konfigurationen
- Datenbank- und Migrationsänderungen
- Tests und Testinfrastruktur
- Dokumentationsänderungen
- Rücknahmen und Korrekturen vorheriger Änderungen

Eine Änderung darf nicht undokumentiert bleiben.

### 2.1 Pflichtangaben

Jeder Eintrag soll enthalten:

- Datum und Uhrzeit
- KI-Agent oder ausführende Person
- Betroffene Komponenten und Dateien
- Beschreibung der Änderung
- Grund und Ziel der Änderung
- Technische Auswirkungen
- Durchgeführte Tests
- Testergebnisse
- Bekannte Einschränkungen
- Noch offene Arbeiten

Nicht bekannte Angaben müssen ausdrücklich als `Unbekannt` gekennzeichnet werden.

### 2.2 Dokumentationswahrheit

Es darf ausschließlich dokumentiert werden, was tatsächlich durchgeführt wurde.

Unterscheide klar zwischen:
- Geplant
- In Bearbeitung
- Implementiert
- Getestet
- Erfolgreich verifiziert
- Fehlgeschlagen
- Zurückgenommen

Eine implementierte Funktion darf nicht automatisch als erfolgreich getestet dargestellt werden.

Bestehende Einträge dürfen nicht stillschweigend gelöscht, überschrieben oder verfälscht werden.

## 3. Offizieller CHANGELOG

`CHANGELOG.md` ist ausschließlich für aufbereitete Änderungen bestimmt, die für ein offizielles Release vorgesehen oder freigegeben sind.

Interne Entwicklungsdetails und sämtliche kleinen Zwischenschritte gehören in `Pre_Changelog.md`.

Es dürfen keine unveröffentlichten Änderungen als bereits veröffentlichte Funktionen dargestellt werden.

## 4. Update-Codenamen

Größere zusammenhängende Entwicklungsphasen können einen eigenen Codenamen erhalten.

Beispiele:
- Project Aurora
- Project Sentinel
- Project Phoenix
- Project Horizon

Die tatsächlichen Codenamen werden gemeinsam festgelegt.

Ein Codename soll:
- Eindeutig sein
- Einer konkreten Entwicklungsphase zugeordnet werden
- Einen nachvollziehbaren Schwerpunkt besitzen
- In der Dokumentation einheitlich verwendet werden

Kleine Einzeländerungen benötigen keinen eigenen Codenamen.

## 5. Zusammenarbeit mehrerer KI-Agenten

Alle KI-Agenten arbeiten nach denselben Dokumentationsregeln.

Dabei gilt:
- Jede KI dokumentiert ihre eigenen Änderungen.
- Änderungen anderer Agenten dürfen nicht als eigene ausgegeben werden.
- Unbekannte Urheberschaft wird als `Unbekannt` gekennzeichnet.
- Vorhandene Änderungen anderer Agenten müssen erhalten bleiben.
- Konflikte zwischen Änderungen müssen offengelegt werden.
- Gemeinsame Änderungen werden als gemeinsame Arbeit dokumentiert, sofern dies zutrifft.

Vor jeder größeren Arbeit ist der aktuelle Projektzustand zu prüfen.

## 6. Schutz des bestehenden Projekts

Bestehende Funktionen, Änderungen und Architekturentscheidungen müssen berücksichtigt werden.

Ohne ausdrückliche Genehmigung sind verboten:

- `git reset` mit Verlust bestehender Änderungen
- `git clean` oder vergleichbare Löschoperationen
- Unkontrolliertes Überschreiben vorhandener Dateien
- Löschen unbekannter oder nicht zugeordneter Dateien
- Blindes Rebasing oder Zurücksetzen
- Unautorisierte Commits
- Unautorisierte Pushes oder Merges
- Unautorisierte Releases
- Unautorisierte Deployments
- Änderungen an Produktionsdatenbanken
- Änderungen an produktiven Daten
- DNS- und Firewall-Änderungen
- Löschen oder Überschreiben von virtuellen Maschinen

Die Erhaltung vorhandener Arbeit hat Vorrang vor einer vermeintlich schnelleren Umsetzung.

## 7. Sicherheit und Plugin-Kompatibilität

Sicherheitsverbesserungen dürfen nicht unnötig die vorgesehenen Funktionen des Plugin-Systems einschränken.

Insbesondere müssen folgende Funktionen grundsätzlich berücksichtigt werden:

- Externe HTTP- und HTTPS-Verbindungen
- YouTube-Wiedergabe
- Externe APIs
- OAuth und externe Anmeldedienste
- Externe Medien und Radiostreams
- Plugin-eigene Provider
- Vanilla- und React-basierte Plugin-Oberflächen

Berechtigungen sollen granular, nachvollziehbar und kontrolliert umgesetzt werden.

Sicherheitsmaßnahmen müssen anhand realer Tests überprüft werden. Eine bloße Implementierung oder theoretische Annahme gilt nicht als Sicherheitsnachweis.

## 8. Qualitäts- und Testpflicht

Nach jeder Änderung sind angemessene Prüfungen durchzuführen.

Dazu gehören, abhängig vom Änderungsumfang:

- Syntaxprüfung
- Typprüfung
- Unit-Tests
- Integrationstests
- Sicherheitstests
- Funktionstests
- Regressionstests
- Build-Prüfungen

Testresultate müssen wahrheitsgemäß dokumentiert werden.

Nicht durchgeführte Tests sind ausdrücklich als nicht durchgeführt zu kennzeichnen.


## Verbindliche Dokumentationspflicht – Pre_Changelog.md

Jeder KI-Agent muss am Ende seiner Arbeit alle tatsächlich vorgenommenen Änderungen vollständig in `Pre_Changelog.md` dokumentieren – unabhängig davon, wie klein oder groß die Änderung war.

Das gilt insbesondere für:

- Neue Funktionen und Erweiterungen.
- Fehlerbehebungen und Bugfixes.
- Sicherheitsverbesserungen.
- Änderungen an bestehenden Funktionen.
- Änderungen an Tests und Testinfrastruktur.
- Änderungen an Konfigurationen und Abhängigkeiten.
- Dokumentationsänderungen.
- Entfernte oder ersetzte Komponenten.
- Rücknahmen und Korrekturen vorheriger Änderungen.

### Anforderungen an jeden Eintrag

Jeder Eintrag muss enthalten:

1. Datum und Uhrzeit.
2. Ausführenden Agenten beziehungsweise Urheber.
3. Betroffene Dateien und Komponenten.
4. Beschreibung der vorgenommenen Änderungen.
5. Grund und Ziel der Änderungen.
6. Auswirkungen auf bestehende Funktionen.
7. Durchgeführte Tests und deren Ergebnisse.
8. Bekannte Einschränkungen und offene Punkte.
9. Status: geplant, begonnen, implementiert, getestet, verifiziert, fehlgeschlagen oder zurückgenommen.

### Verbindlicher Abschlussablauf

1. Alle Änderungen überprüfen.
2. Tests und Prüfergebnisse erfassen.
3. `Pre_Changelog.md` um einen neuen Eintrag am Ende der Datei ergänzen.
4. Prüfen, ob der Eintrag vollständig und korrekt ist.
5. Abschließend den Git-Status kontrollieren.

**Wichtig:**

- Bestehende Einträge dürfen nicht gelöscht, überschrieben oder nachträglich verfälscht werden.
- Es wird ausschließlich ein neuer Eintrag am Ende ergänzt.
- Auch fehlgeschlagene oder teilweise abgeschlossene Arbeiten müssen dokumentiert werden.
- Nicht ausgeführte Änderungen dürfen nicht als implementiert dargestellt werden.
- Bei rein lesenden Untersuchungen ohne Projektänderungen ist kein Änderungsbericht zu erfinden. Das Untersuchungsergebnis gehört dann in den Abschlussbericht.
- Wenn `Pre_Changelog.md` nicht beschreibbar ist, muss der Agent dies ausdrücklich im Abschlussbericht melden.
- Kein Auftrag gilt als vollständig abgeschlossen, solange die Dokumentationspflicht für tatsächlich vorgenommene Änderungen nicht erfüllt wurde.

## 9. Abschlussbericht

Nach jedem Arbeitsauftrag muss die KI einen verständlichen Abschlussbericht liefern.

Dieser muss mindestens enthalten:

1. Zusammenfassung der Änderungen
2. Betroffene Dateien und Komponenten
3. Aktualisierung von `Pre_Changelog.md`
4. Durchgeführte Tests und Ergebnisse
5. Bekannte Probleme und Einschränkungen
6. Noch offene Aufgaben
7. Angaben zu nicht ausgeführten oder fehlgeschlagenen Schritten

Bei größeren Arbeiten ist zusätzlich der aktuelle Projektstatus anzugeben.

## 10. Verbindlicher Abschlusscheck

Vor Abschluss jedes Arbeitsauftrags muss geprüft werden:

- Wurden alle Änderungen dokumentiert?
- Ist `Pre_Changelog.md` aktuell?
- Wurden keine fremden Änderungen überschrieben?
- Sind Testergebnisse korrekt wiedergegeben?
- Sind noch offene Probleme aufgeführt?
- Wurden keine nicht genehmigten Aktionen ausgeführt?

Wenn eine Änderung unerwartet auftritt, muss die KI die Arbeit stoppen, den Zustand dokumentieren und Rücksprache halten.

## 11. Verbindlichkeit

Diese Richtlinien gelten dauerhaft für die gesamte Entwicklung von WebRadio.

Sie gelten für:
- Alle KI-Agenten
- Alle Entwickler
- Alle Entwicklungsphasen
- Alle Beta- und Release-Versionen
- Gemeinsame Arbeit zwischen Mensch und KI

Jeder Agent muss diese Vorgaben zu Beginn seiner Arbeit berücksichtigen.

**Grundprinzip: Keine undokumentierten Änderungen, keine verlorene Arbeit und keine unbelegten Erfolgsmeldungen.**