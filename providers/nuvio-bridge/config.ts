export interface NuvioBridgeConfig {
  /**
   * Optional URL to a Nuvio repository manifest.json.
   * Example: "https://raw.githubusercontent.com/<user>/<repo>/main/manifest.json"
   * Can also be configured at runtime inside Vega Provider Settings (kvStore).
   */
  NUVIO_MANIFEST_URL: string;

  /**
   * Optional list of direct Nuvio plugin .js URLs to load dynamically at runtime.
   */
  NUVIO_PLUGIN_URLS: string[];

  /**
   * Optional allowlist of plugin IDs, names, or filenames.
   * Leave empty ([]) to run all enabled plugins.
   */
  ENABLED_PLUGINS: string[];

  /**
   * Per-plugin execution timeout in milliseconds.
   */
  PLUGIN_TIMEOUT_MS: number;

  /**
   * Run local plugins dropped into `providers/nuvio-bridge/nuvio-plugins/` and
   * compiled at build time (recommended for React Native / Hermes reliability).
   */
  INCLUDE_BUNDLED_PLUGINS: boolean;

  /**
   * Attempt dynamic execution (`new Function`) for remote manifest/URL plugins.
   * Automatically degrades with a warning if the runtime blocks dynamic code or
   * rejects ES2017+ async/await syntax (Hermes fallback).
   */
  ALLOW_DYNAMIC_EXEC: boolean;

  /**
   * Cache duration (in ms) for fetched manifests and remote plugin scripts.
   */
  MANIFEST_CACHE_TTL_MS: number;

  /**
   * When true, waits for all enabled plugins to finish before returning streams.
   * When false (default), returns shortly after the first stream(s) arrive (3.5s
   * grace window) and warms the remaining plugins in the background cache.
   */
  LOAD_ALL_SERVERS: boolean;

  /**
   * OPTIONAL TMDB API key fallback.
   * Leave empty to use free, keyless Cinemeta metadata resolution.
   */
  TMDB_API_KEY: string;
}

export const defaultConfig: NuvioBridgeConfig = {
  NUVIO_MANIFEST_URL: "https://eclipsia.dpdns.org/yhzgf093/manifest.json",
  NUVIO_PLUGIN_URLS: [],
  ENABLED_PLUGINS: [],
  PLUGIN_TIMEOUT_MS: 10000,
  INCLUDE_BUNDLED_PLUGINS: true,
  ALLOW_DYNAMIC_EXEC: true,
  MANIFEST_CACHE_TTL_MS: 30 * 60 * 1000,
  LOAD_ALL_SERVERS: false,
  TMDB_API_KEY: "",
};
