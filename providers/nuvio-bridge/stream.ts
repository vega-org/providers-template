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

interface PluginPerf {
  hits: number;
  fails: number;
  avgMs: number;
}

interface StreamCacheEntry {
  streams: Stream[];
  complete: boolean;
  expiresAt: number;
}

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_STREAM_CACHE_ENTRIES = 20;
const FIRST_STREAM_GRACE_MS = 3500;

const pluginPerf = new Map<string, PluginPerf>();
const streamCache = new Map<string, StreamCacheEntry>();
const inFlightSweeps = new Set<string>();

function recordPluginPerf(pluginId: string, elapsedMs: number, streamCount: number, failed: boolean) {
  const key = pluginId.toLowerCase();
  const prev = pluginPerf.get(key) || { hits: 0, fails: 0, avgMs: elapsedMs };
  const samples = prev.hits + prev.fails;
  const nextAvg = samples === 0 ? elapsedMs : Math.round((prev.avgMs * Math.min(samples, 5) + elapsedMs) / (Math.min(samples, 5) + 1));
  pluginPerf.set(key, {
    hits: prev.hits + (streamCount > 0 ? 1 : 0),
    fails: prev.fails + (failed ? 1 : 0),
    avgMs: nextAvg,
  });
}

function sortPluginsByPerf(plugins: LoadedNuvioPlugin[]): LoadedNuvioPlugin[] {
  return [...plugins].sort((a, b) => {
    const pa = pluginPerf.get(a.id.toLowerCase());
    const pb = pluginPerf.get(b.id.toLowerCase());
    // Tier 0: known working plugins (hits > 0), sorted fastest first
    // Tier 1: unknown / neutral plugins
    // Tier 2: plugins that only failed/timed out with 0 hits
    const tier = (p?: PluginPerf) => (!p ? 1 : p.hits > 0 ? 0 : p.fails > 0 ? 2 : 1);
    const ta = tier(pa);
    const tb = tier(pb);
    if (ta !== tb) return ta - tb;
    if (pa && pb && ta === 0) return pa.avgMs - pb.avgMs;
    return 0;
  });
}

function setStreamCache(key: string, streams: Stream[], complete: boolean, isDownload?: boolean) {
  const existing = streamCache.get(key);
  const merged = existing
    ? dedupeAndSortStreams([...existing.streams, ...streams], isDownload)
    : dedupeAndSortStreams(streams, isDownload);
  if (streamCache.size >= MAX_STREAM_CACHE_ENTRIES && !streamCache.has(key)) {
    const oldestKey = streamCache.keys().next().value;
    if (oldestKey !== undefined) streamCache.delete(oldestKey);
  }
  streamCache.set(key, {
    streams: merged,
    complete: Boolean(complete || existing?.complete),
    expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
  });
}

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

  // Check warm-cache for previously completed sweep on this exact title/manifest
  const cacheKey = `${cfg.NUVIO_MANIFEST_URL}|${cfg.ENABLED_PLUGINS.join(",")}|${mediaType}|${tmdbId}|${season ?? ""}|${episode ?? ""}|${isDownload ? "dl" : "play"}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.complete && cached.streams.length > 0) {
    return cached.streams;
  }

  // Sort plugins so fast working plugins from this session run first automatically
  const orderedPlugins = sortPluginsByPerf(plugins);

  // Run plugins through a bounded concurrency pool (4 workers) because each plugin
  // can internally issue 3-6 parallel fetch() calls; keeping outer concurrency low
  // prevents Android OkHttp congestion and lets multi-hop scrapers finish cleanly.
  const startedAt = Date.now();
  const perPluginTimeout =
    orderedPlugins.length > 10 ? Math.min(cfg.PLUGIN_TIMEOUT_MS, 10000) : cfg.PLUGIN_TIMEOUT_MS;
  let rawCount = 0;
  let validCount = 0;
  let firstStreamAt: number | null = null;

  const shouldStop = (): boolean => {
    if (cfg.LOAD_ALL_SERVERS) return false;
    const elapsed = Date.now() - startedAt;
    if (validCount >= 12) return true;
    if (firstStreamAt !== null && Date.now() - firstStreamAt >= FIRST_STREAM_GRACE_MS) {
      return true;
    }
    if (validCount === 0 && elapsed >= 18000) return true;
    return false;
  };

  const settled = await runWithConcurrency(
    orderedPlugins,
    4,
    async (plugin) => {
      const t0 = Date.now();
      try {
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
        recordPluginPerf(plugin.id, Date.now() - t0, mapped.length, false);
        if (mapped.length > 0) {
          validCount += mapped.length;
          if (firstStreamAt === null) firstStreamAt = Date.now();
        }
        return mapped;
      } catch (err) {
        recordPluginPerf(plugin.id, Date.now() - t0, 0, true);
        throw err;
      }
    },
    shouldStop,
  );

  const allStreams: Stream[] = cached && cached.expiresAt > Date.now() ? [...cached.streams] : [];
  const runErrors: string[] = [];
  const remainingPlugins: LoadedNuvioPlugin[] = [];
  let executedCount = 0;

  settled.forEach((result, idx) => {
    if (!result) {
      remainingPlugins.push(orderedPlugins[idx]);
      return;
    }
    executedCount++;
    if (result.status === "fulfilled") {
      allStreams.push(...result.value);
    } else {
      const msg =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
      runErrors.push(`${orderedPlugins[idx].name}: ${msg}`);
      console.warn(`[nuvio-bridge] Plugin "${orderedPlugins[idx].name}" failed:`, msg);
    }
  });

  const finalStreams = dedupeAndSortStreams(allStreams, isDownload);
  if (finalStreams.length === 0) {
    const targetDesc =
      mediaType === "tv" ? `tv/${tmdbId} S${season}E${episode}` : `movie/${tmdbId}`;
    const parts = [
      `No playable streams (${targetDesc})`,
      `plugins=${executedCount}/${orderedPlugins.length}`,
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

  // Save current results to warm-cache
  setStreamCache(cacheKey, finalStreams, remainingPlugins.length === 0, isDownload);

  // Best-effort background warm-up for remaining plugins (2 workers max so video
  // playback buffering isn't starved; extra servers appear instantly on re-open!)
  if (remainingPlugins.length > 0 && !inFlightSweeps.has(cacheKey)) {
    inFlightSweeps.add(cacheKey);
    void runWithConcurrency(remainingPlugins, 2, async (plugin) => {
      const t0 = Date.now();
      try {
        const raw = await withTimeout(
          Promise.resolve().then(() =>
            plugin.getStreams(tmdbId, mediaType, season, episode),
          ),
          perPluginTimeout,
          plugin.name,
        );
        const mapped = mapNuvioStreamsToVega(plugin.name, raw, isDownload);
        recordPluginPerf(plugin.id, Date.now() - t0, mapped.length, false);
        if (mapped.length > 0) {
          setStreamCache(cacheKey, mapped, false, isDownload);
        }
        return mapped;
      } catch {
        recordPluginPerf(plugin.id, Date.now() - t0, 0, true);
        return [];
      }
    })
      .then(() => {
        setStreamCache(cacheKey, [], true, isDownload);
      })
      .catch(() => {})
      .then(() => {
        inFlightSweeps.delete(cacheKey);
      });
  }

  return finalStreams;
};
