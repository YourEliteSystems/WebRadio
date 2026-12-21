"use strict";

/**
 * MusicBrainzService – fester Core-Dienst für die MediaHub-Genre-Suche.
 *
 * Der Renderer darf keine beliebige MusicBrainz-URL und keine allgemeine
 * externe Origin erhalten. Der Dienst baut ausschließlich die dokumentierte
 * Artist-Suche, nutzt den bestehenden PluginNetworkClient (DNS-Prüfung,
 * IP-Pinning, Redirect-Prüfung) und liefert nur die benötigten Artist-/Tag-
 * Felder zurück.
 */

const PluginNetworkClient = require("../../plugins/isolation/PluginNetworkClient");

const MUSICBRAINZ_ORIGIN = "https://musicbrainz.org";
const MAX_ARTIST_LENGTH = 200;
const DEFAULT_MIN_INTERVAL_MS = 1100;
const CORE_POLICY = Object.freeze({
  pluginId: "core:musicbrainz",
  externalOrigins: Object.freeze([MUSICBRAINZ_ORIGIN]),
  capabilityOrigins: Object.freeze([])
});

function sanitizeArtist(value) {
  if (typeof value !== "string") return null;
  // Kontrollzeichen werden absichtlich entfernt (ESLint-Regel hier beabsichtigt).
  // eslint-disable-next-line no-control-regex
  const artist = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (artist.length === 0 || artist.length > MAX_ARTIST_LENGTH) return null;
  return artist;
}

function projectArtist(artist) {
  if (!artist || typeof artist !== "object") return null;
  if (typeof artist.name !== "string" || artist.name.trim().length === 0) return null;
  const tags = Array.isArray(artist.tags)
    ? artist.tags
      .filter((tag) => tag && typeof tag.name === "string" && Number.isFinite(Number(tag.count)))
      .slice(0, 10)
      .map((tag) => ({ name: tag.name.slice(0, 100), count: Number(tag.count) }))
    : [];
  return {
    id: typeof artist.id === "string" ? artist.id : null,
    name: typeof artist.name === "string" ? artist.name.slice(0, 300) : null,
    tags
  };
}

class MusicBrainzService {
  constructor(options = {}) {
    this.network = options.networkClient || options.network || PluginNetworkClient;
    this.minIntervalMs = Number.isInteger(options.minIntervalMs)
      ? Math.max(0, options.minIntervalMs)
      : DEFAULT_MIN_INTERVAL_MS;
    this.now = options.now || (() => Date.now());
    this.maxQueue = Number.isInteger(options.maxQueue)
      ? Math.max(1, options.maxQueue)
      : 8;
    this.lastRequestAt = 0;
    this.queue = Promise.resolve();
    this.pending = 0;
  }

  buildUrl(artist) {
    const query = new URLSearchParams({
      query: `artist:"${artist}"`,
      fmt: "json",
      limit: "3"
    });
    return `${MUSICBRAINZ_ORIGIN}/ws/2/artist/?${query.toString()}`;
  }

  async searchArtists(value) {
    const artist = sanitizeArtist(value);
    if (!artist) {
      const error = new Error("Der Künstlername ist ungültig.");
      error.code = "INVALID_ARTIST";
      throw error;
    }
    if (this.pending >= this.maxQueue) {
      const error = new Error("MusicBrainz-Anfrage wartet bereits zu lange; bitte später erneut versuchen.");
      error.code = "BUSY";
      throw error;
    }
    this.pending += 1;

    const run = async () => {
      const wait = Math.max(0, this.minIntervalMs - (this.now() - this.lastRequestAt));
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = this.now();
      const result = await this.network.request(CORE_POLICY, {
        url: this.buildUrl(artist),
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "WebRadio/1.0.8 (https://github.com/YourEliteSystems/WebRadio)"
        },
        timeoutMs: 6500,
        maxBytes: 256 * 1024
      });
      if (!result || result.ok !== true) {
        const error = new Error(result?.error?.message || "MusicBrainz ist nicht erreichbar.");
        error.code = result?.error?.code || "MUSICBRAINZ_FAILED";
        throw error;
      }
      let payload;
      try {
        payload = JSON.parse(typeof result.text === "string" ? result.text : "");
      } catch {
        const error = new Error("MusicBrainz lieferte keine gültige JSON-Antwort.");
        error.code = "INVALID_RESPONSE";
        throw error;
      }
      return {
        artists: (Array.isArray(payload?.artists) ? payload.artists : [])
          .map(projectArtist)
          .filter(Boolean)
      };
    };

    // MusicBrainz verlangt max. einen Request pro Sekunde. Die Queue hält
    // parallele UI-Aufrufe zurück, statt das Rate-Limit zu verletzen.
    const pending = this.queue.then(run, run).finally(() => {
      this.pending = Math.max(0, this.pending - 1);
    });
    this.queue = pending.catch(() => {});
    return pending;
  }
}

const service = new MusicBrainzService();
service.MusicBrainzService = MusicBrainzService;
service.MUSICBRAINZ_ORIGIN = MUSICBRAINZ_ORIGIN;
module.exports = service;
