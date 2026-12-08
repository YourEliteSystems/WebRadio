# Quarantäne – Beta.2

Hier liegen Dateien, die nach Prüfung als nachweislich tot bzw. ersetzt
eingestuft wurden. Sie sind **nicht** Teil des Builds, der Runtime, der
Plugin-Discovery oder der Tests und werden von der Anwendung nicht geladen.

Die Quarantäne liegt bewusst außerhalb von `renderer/`, `electron/`, `dist/`,
`plugins/` und `scripts/`, damit kein Discovery-, Build- oder Ladepfad sie
erreichen kann.

## Inhalt

| Datei | Ursprung | Begründung | Ersatz |
|---|---|---|---|
| `renderer/settings.js.backup` | `renderer/settings.js.backup` | Eigenständige Vanilla-JS-Implementierung der Einstellungen (32 KB). Keine Referenz in HTML, JS, Build-Skripten, Tests oder `electron-builder.yml`. `renderer/settings.html` lädt ausschließlich `dist/settings.js`, das aus `renderer/settings.jsx` gebaut wird. | `renderer/settings.jsx` + `renderer/dist/settings.js` |

## Wiederherstellen

```bash
mv quarantine/beta2/renderer/settings.js.backup renderer/settings.js.backup
```

Vor einer endgültigen Löschung ist zusätzlich die Git-Historie zu prüfen; die
Datei war vor der Quarantäne getrackt.
