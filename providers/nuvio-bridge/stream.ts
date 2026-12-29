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
  createFetchDiagnostics,
  createNuvioRuntimeGlobals,
  FetchDiagnostics,
  isPluginAllowed,
  loadDynamicPlugins,
  LoadedNuvioPlugin,
  runWithConcurrency,
  withTimeout,
} from "./lib/runtime";

function instantiateBundledPlugins(
  enabledPlugins: string[],
  timeoutMs: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  stats?: FetchDiagnostics,
): LoadedNuvioPlugin[] {
  const loaded: LoadedNuvioPlugin[] = [];

  for (const entry of bundledNuvioPlugins) {
    if (!isPluginAllowed(enabledPlugins, [entry.id, entry.name, entry.filename])) {
      continue;
    }
    try {
      const env = createNuvioRuntimeGlobals(providerContext, timeoutMs, signal, stats);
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
    throw new Error(
      `Could not resolve tmdbId for link="${link}" (imdbId="${imdbId}").`,
    );
  }

  // Gather bundled (Hermes-safe build-time) + dynamic (manifest/URL) plugins
  const fetchStats = createFetchDiagnostics();
  const loadErrors: string[] = [];
  const plugins: LoadedNuvioPlugin[] = [];
  if (cfg.INCLUDE_BUNDLED_PLUGINS) {
    plugins.push(
      ...instantiateBundledPlugins(
        cfg.ENABLED_PLUGINS,
        cfg.PLUGIN_TIMEOUT_MS,
        providerContext,
        signal,
        fetchStats,
      ),
    );
  }

  const dynamicPlugins = await loadDynamicPlugins(
    cfg,
    mediaType,
    providerContext,
    signal,
    loadErrors,
    fetchStats,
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
    if (loadErrors.length > 0) {
      throw new Error(
        `Nuvio Bridge failed to load plugins (${loadErrors.length} error(s)): ${loadErrors[0]}`,
      );
    }
    throw new Error(
      "No Nuvio plugins configured. Open Settings and set NUVIO_MANIFEST_URL or NUVIO_PLUGIN_URLS.",
    );
  }

  // Run plugins through a bounded concurrency pool (4 workers) because each plugin
  // can internally issue 3-6 parallel fetch() calls; keeping outer concurrency low
  // prevents Android OkHttp congestion and lets multi-hop scrapers finish cleanly.
  const startedAt = Date.now();
  const perPluginTimeout =
    plugins.length > 10 ? Math.min(cfg.PLUGIN_TIMEOUT_MS, 10000) : cfg.PLUGIN_TIMEOUT_MS;
  let rawCount = 0;
  let validCount = 0;

  const shouldStop = (): boolean => {
    const elapsed = Date.now() - startedAt;
    if (validCount >= 8 && elapsed >= 4000) return true;
    if (validCount >= 4 && elapsed >= 6500) return true;
    if (validCount >= 1 && elapsed >= 10000) return true;
    if (elapsed >= 18000) return true;
    return false;
  };

  const settled = await runWithConcurrency(
    plugins,
    4,
    async (plugin) => {
      const raw = await withTimeout(
        Promise.resolve().then(() =>
          plugin.getStreams(tmdbId, mediaType, season, episode),
        ),
        perPluginTimeout,
        plugin.name,
      );
      if (Array.isArray(raw)) rawCount += raw.length;
      else if (raw && Array.isArray((raw as any).streams)) rawCount += (raw as any).streams.length;
      const mapped = mapNuvioStreamsToVega(plugin.name, raw, isDownload);
      validCount += mapped.length;
      return mapped;
    },
    shouldStop,
  );

  const allStreams: Stream[] = [];
  const runErrors: string[] = [];
  let executedCount = 0;
  settled.forEach((result, idx) => {
    if (!result) return;
    executedCount++;
    if (result.status === "fulfilled") {
      allStreams.push(...result.value);
    } else {
      const msg =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
      runErrors.push(`${plugins[idx].name}: ${msg}`);
      console.warn(`[nuvio-bridge] Plugin "${plugins[idx].name}" failed:`, msg);
    }
  });

  const finalStreams = dedupeAndSortStreams(allStreams, isDownload);
  if (finalStreams.length === 0) {
    const targetDesc =
      mediaType === "tv" ? `tv/${tmdbId} S${season}E${episode}` : `movie/${tmdbId}`;
    const parts = [
      `No playable streams (${targetDesc})`,
      `plugins=${executedCount}/${plugins.length}`,
      `loadErr=${loadErrors.length}`,
      `runErr=${runErrors.length}`,
      `raw=${rawCount}`,
      `fetch(ok=${fetchStats.ok}, httpErr=${fetchStats.httpErr}, netErr=${fetchStats.netErr})`,
    ];
    if (runErrors[0]) parts.push(`firstRunErr=${runErrors[0]}`);
    if (fetchStats.lastNetErr) parts.push(`lastNet=${fetchStats.lastNetErr}`);
    else if (fetchStats.lastHttpErr) parts.push(`lastHttp=${fetchStats.lastHttpErr}`);
    throw new Error(parts.join(" | "));
  }

  return finalStreams;
};
