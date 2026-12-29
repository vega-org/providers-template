import { ProviderContext, Stream } from "../types";
import { bundledNuvioPlugins } from "./generated/bundledPlugins";
import { resolveBridgeConfig } from "./lib/configResolver";
import { dedupeAndSortStreams, mapNuvioStreamsToVega } from "./lib/mapper";
import {
  BridgeMediaType,
  parseBridgeLink,
  resolveImdbToTmdb,
  searchCinemeta,
} from "./lib/metadata";
import {
  createNuvioRuntimeGlobals,
  isPluginAllowed,
  loadDynamicPlugins,
  LoadedNuvioPlugin,
  withTimeout,
} from "./lib/runtime";

function instantiateBundledPlugins(
  enabledPlugins: string[],
  timeoutMs: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): LoadedNuvioPlugin[] {
  const loaded: LoadedNuvioPlugin[] = [];

  for (const entry of bundledNuvioPlugins) {
    if (!isPluginAllowed(enabledPlugins, [entry.id, entry.name, entry.filename])) {
      continue;
    }
    try {
      const env = createNuvioRuntimeGlobals(providerContext, timeoutMs, signal);
      const exported = entry.factory(env);
      const fn =
        typeof exported?.getStreams === "function"
          ? exported.getStreams
          : typeof exported?.default?.getStreams === "function"
            ? exported.default.getStreams
            : typeof env.module.exports?.getStreams === "function"
              ? env.module.exports.getStreams
              : null;

      if (!fn) {
        console.warn(
          `[nuvio-bridge] Bundled plugin "${entry.name}" (${entry.filename}) does not export getStreams().`,
        );
        continue;
      }

      loaded.push({
        id: entry.id,
        name: entry.name,
        source: "bundled",
        getStreams: fn,
      });
    } catch (err) {
      console.warn(
        `[nuvio-bridge] Failed to initialize bundled plugin "${entry.name}":`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return loaded;
}

export const getStream = async function ({
  link,
  type,
  signal,
  providerContext,
  isDownload,
  tmdbId: directTmdbId,
  imdbId: directImdbId,
  mediaType: directMediaType,
  season: directSeason,
  episode: directEpisode,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
  tmdbId?: string | number;
  imdbId?: string;
  mediaType?: string;
  season?: number | string | null;
  episode?: number | string | null;
}): Promise<Stream[]> {
  const cfg = await resolveBridgeConfig(providerContext);

  // Parse structured bridge URL / JSON / shorthand link, allowing direct overrides
  const parsed = parseBridgeLink(link, directMediaType || type);
  const mediaType: BridgeMediaType = directMediaType
    ? String(directMediaType).toLowerCase() === "tv" ||
      String(directMediaType).toLowerCase() === "series"
      ? "tv"
      : "movie"
    : parsed.mediaType;

  let tmdbId =
    directTmdbId !== undefined && directTmdbId !== null && String(directTmdbId).trim()
      ? String(directTmdbId).trim()
      : parsed.tmdbId || "";

  const imdbId = directImdbId ? String(directImdbId).trim() : parsed.imdbId || "";

  let season: number | null = null;
  let episode: number | null = null;
  if (mediaType === "tv") {
    const rawSeason =
      directSeason !== undefined && directSeason !== null
        ? Number(directSeason)
        : parsed.season;
    const rawEpisode =
      directEpisode !== undefined && directEpisode !== null
        ? Number(directEpisode)
        : parsed.episode;
    season =
      typeof rawSeason === "number" && Number.isFinite(rawSeason) && rawSeason >= 0
        ? Math.floor(rawSeason)
        : 1;
    episode =
      typeof rawEpisode === "number" && Number.isFinite(rawEpisode) && rawEpisode >= 0
        ? Math.floor(rawEpisode)
        : 1;
  }

  // Keyless IMDb -> TMDB resolution when only imdbId is available
  if (!tmdbId && imdbId) {
    const resolved = await resolveImdbToTmdb(
      imdbId,
      mediaType,
      cfg.TMDB_API_KEY,
      providerContext,
      signal,
    );
    if (resolved) tmdbId = resolved;
  }

  // Last-resort keyless title -> TMDB resolution
  if (!tmdbId && parsed.title) {
    const hits = await searchCinemeta(
      parsed.title,
      [mediaType],
      1,
      providerContext,
      signal,
    );
    if (hits[0]?.tmdbId) {
      tmdbId = hits[0].tmdbId;
    } else if (hits[0]?.imdbId) {
      const resolved = await resolveImdbToTmdb(
        hits[0].imdbId,
        mediaType,
        cfg.TMDB_API_KEY,
        providerContext,
        signal,
      );
      if (resolved) tmdbId = resolved;
    }
  }

  if (!tmdbId) {
    console.warn(
      `[nuvio-bridge] Could not resolve tmdbId for link="${link}" (imdbId="${imdbId}").`,
    );
    return [];
  }

  // Gather bundled (Hermes-safe build-time) + dynamic (manifest/URL) plugins
  const plugins: LoadedNuvioPlugin[] = [];
  if (cfg.INCLUDE_BUNDLED_PLUGINS) {
    plugins.push(
      ...instantiateBundledPlugins(
        cfg.ENABLED_PLUGINS,
        cfg.PLUGIN_TIMEOUT_MS,
        providerContext,
        signal,
      ),
    );
  }

  const dynamicPlugins = await loadDynamicPlugins(
    cfg,
    mediaType,
    providerContext,
    signal,
  );
  // Avoid duplicating a plugin already bundled under the same ID
  const seenIds = new Set(plugins.map((p) => p.id.toLowerCase()));
  for (const dyn of dynamicPlugins) {
    if (!seenIds.has(dyn.id.toLowerCase())) {
      plugins.push(dyn);
      seenIds.add(dyn.id.toLowerCase());
    }
  }

  if (plugins.length === 0) {
    console.warn(
      "[nuvio-bridge] No Nuvio plugins configured. Set NUVIO_MANIFEST_URL or NUVIO_PLUGIN_URLS " +
        "in config.ts / Provider Settings, or drop .js plugins into providers/nuvio-bridge/nuvio-plugins/ and rebuild.",
    );
    return [];
  }

  // Run all plugins in parallel with individual timeouts and isolated error handling
  const settled = await Promise.allSettled(
    plugins.map(async (plugin) => {
      const raw = await withTimeout(
        Promise.resolve().then(() =>
          plugin.getStreams(tmdbId, mediaType, season, episode),
        ),
        cfg.PLUGIN_TIMEOUT_MS,
        plugin.name,
      );
      return mapNuvioStreamsToVega(plugin.name, raw, isDownload);
    }),
  );

  const allStreams: Stream[] = [];
  settled.forEach((result, idx) => {
    if (result.status === "fulfilled") {
      allStreams.push(...result.value);
    } else {
      console.warn(
        `[nuvio-bridge] Plugin "${plugins[idx].name}" failed:`,
        result.reason instanceof Error ? result.reason.message : String(result.reason),
      );
    }
  });

  return dedupeAndSortStreams(allStreams, isDownload);
};
