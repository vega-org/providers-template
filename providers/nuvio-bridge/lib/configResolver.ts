import { ProviderContext } from "../../types";
import { defaultConfig, NuvioBridgeConfig } from "../config";

function parseStringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return undefined;
}

export async function resolveBridgeConfig(
  providerContext?: ProviderContext,
): Promise<NuvioBridgeConfig> {
  const cfg: NuvioBridgeConfig = {
    ...defaultConfig,
    NUVIO_PLUGIN_URLS: [...defaultConfig.NUVIO_PLUGIN_URLS],
    ENABLED_PLUGINS: [...defaultConfig.ENABLED_PLUGINS],
  };

  const kvStore = providerContext?.kvStore;
  if (!kvStore || typeof kvStore.get !== "function") {
    return cfg;
  }

  try {
    const [
      manifestUrl,
      pluginUrls,
      enabledPlugins,
      timeoutMs,
      includeBundled,
      allowDynamic,
      loadAllServers,
      tmdbApiKey,
    ] = await Promise.all([
      kvStore.get<string>("NUVIO_MANIFEST_URL"),
      kvStore.get<string | string[]>("NUVIO_PLUGIN_URLS"),
      kvStore.get<string | string[]>("ENABLED_PLUGINS"),
      kvStore.get<number | string>("PLUGIN_TIMEOUT_MS"),
      kvStore.get<boolean>("INCLUDE_BUNDLED_PLUGINS"),
      kvStore.get<boolean>("ALLOW_DYNAMIC_EXEC"),
      kvStore.get<boolean>("LOAD_ALL_SERVERS"),
      kvStore.get<string>("TMDB_API_KEY"),
    ]);

    if (typeof manifestUrl === "string" && manifestUrl.trim()) {
      cfg.NUVIO_MANIFEST_URL = manifestUrl.trim();
    }

    const parsedPluginUrls = parseStringList(pluginUrls);
    if (parsedPluginUrls && parsedPluginUrls.length > 0) {
      cfg.NUVIO_PLUGIN_URLS = parsedPluginUrls;
    }

    const parsedEnabled = parseStringList(enabledPlugins);
    if (parsedEnabled && parsedEnabled.length > 0) {
      cfg.ENABLED_PLUGINS = parsedEnabled;
    }

    const parsedTimeout = Number(timeoutMs);
    if (Number.isFinite(parsedTimeout) && parsedTimeout >= 1000) {
      cfg.PLUGIN_TIMEOUT_MS = Math.min(parsedTimeout, 60000);
    }

    if (typeof includeBundled === "boolean") {
      cfg.INCLUDE_BUNDLED_PLUGINS = includeBundled;
    }

    if (typeof allowDynamic === "boolean") {
      cfg.ALLOW_DYNAMIC_EXEC = allowDynamic;
    }

    if (typeof loadAllServers === "boolean") {
      cfg.LOAD_ALL_SERVERS = loadAllServers;
    }

    if (typeof tmdbApiKey === "string" && tmdbApiKey.trim()) {
      cfg.TMDB_API_KEY = tmdbApiKey.trim();
    }
  } catch (err) {
    console.warn(
      "[nuvio-bridge] Failed to read kvStore settings, using config.ts defaults:",
      err instanceof Error ? err.message : String(err),
    );
  }

  return cfg;
}
