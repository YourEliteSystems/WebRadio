import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';

import { initPlayer } from './services/playerService';
import { loadAndApplySavedTheme, listenToThemeChanges } from './services/themeService';
import { syncWithMain } from './ui/navigationRegistry';
import { LocalizationProvider } from './localization/index.js';

// Initialize audio context and player
async function bootstrap() {
  try {
    // 1. Initialize Player logic (AudioContext, Worklets, etc.)
    await initPlayer();

    // 2. Gespeichertes Theme vor dem ersten React-Render anwenden
    try {
      await loadAndApplySavedTheme();
    } catch (themeErr) {
      console.warn("Could not load themes:", themeErr);
    }

    // 3. Theme-Änderungen von anderen Fenstern empfangen
    listenToThemeChanges();

    // 4. Render React App (LocalizationProvider liefert Sprache und Texte)
    const container = document.getElementById('app');
    const root = createRoot(container);
    root.render(
      <LocalizationProvider>
        <App />
      </LocalizationProvider>
    );

    // 5. Navigation aus dem Main-Prozess synchronisieren. Plugin-Code wird
    //    hier bewusst nicht geladen: Jedes Plugin läuft in seiner eigenen
    //    isolierten WebContentsView.
    await syncWithMain();

  } catch (err) {
    console.error("Fehler beim Initialisieren der App:", err);
  }
}

bootstrap();