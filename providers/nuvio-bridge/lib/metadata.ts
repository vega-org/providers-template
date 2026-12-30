import { ProviderContext } from "../../types";

export type BridgeMediaType = "movie" | "tv";

export interface BridgeRef {
  tmdbId?: string;
  imdbId?: string;
  mediaType: BridgeMediaType;
  season?: number | null;
  episode?: number | null;
  title?: string;
  /** True when only an IMDb ID was given and no movie/series type was specified. */
  typeAmbiguous?: boolean;
}

export interface NormalizedMeta {
  title: string;
  synopsis: string;
  image: string;
  poster?: string;
  logo?: string;
  imdbId: string;
  tmdbId: string;
  mediaType: BridgeMediaType;
  vegaType: "movie" | "series";
  tags?: string[];
  cast?: string[];
  rating?: string;
  videos?: CinemetaVideo[];
}

export interface CinemetaVideo {
  id?: string;
  title?: string;
  name?: string;
  season?: number;
  episode?: number;
  number?: number;
  overview?: string;
  description?: string;
  thumbnail?: string;
}

const CINEMETA_BASE = "https://v3-cinemeta.strem.io";
const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMG_BASE = "https://image.tmdb.org/t/p/w500";
const TMDB_BG_BASE = "https://image.tmdb.org/t/p/w1280";
const BRIDGE_ORIGIN = "https://nuvio.bridge";
const FALLBACK_IMAGE =
  "https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=600";

function normalizeMediaType(raw?: string | null): BridgeMediaType {
  const lower = String(raw || "").trim().toLowerCase();
  if (lower === "tv" || lower === "series" || lower === "show") {
    return "tv";
  }
  return "movie";
}

function safePositiveInt(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : parseInt(String(raw), 10);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : null;
}

/**
 * Strip trailing years, resolutions, and bracketed release tags so Vega's
 * built-in TMDB auto-search matches titles cleanly.
 */
export function cleanTitle(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:19|20)\d{2}(?:\s*[-–]\s*(?:(?:19|20)\d{2})?)?\)/g, " ")
    .replace(/\b(?:2160p|1080p|720p|480p|360p|4k|uhd|hdr|web-?dl|webrip|bluray|brrip|hdrip|dvdrip|remux|hevc|x264|x265|h264|h265|dual\s+audio|hindi\s+dubbed|multi\s+audio)\b/gi, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isValidHttpUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

export function safeImageUrl(url?: string | null): string {
  return isValidHttpUrl(url) ? url.trim() : FALLBACK_IMAGE;
}

function encodeParams(params: Record<string, string | number | undefined | null>): string {
  const parts: string[] = [];
  for (const key of Object.keys(params)) {
    const val = params[key];
    if (val === undefined || val === null || val === "") continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(val))}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

function parseQueryString(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return out;
  for (const pair of raw.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const val = eq === -1 ? "" : pair.slice(eq + 1);
    try {
      out[decodeURIComponent(key)] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Build a valid HTTPS URL (passes Vega's z.string().url() validation) carrying
 * exact TMDB/IMDb/season/episode identifiers through Vega's metadata pipeline.
 */
export function buildBridgeLink(ref: BridgeRef): string {
  const idPart = ref.tmdbId
    ? ref.tmdbId
    : ref.imdbId
      ? ref.imdbId
      : "unknown";
  const pathType = ref.mediaType === "tv" ? "tv" : "movie";
  const query = encodeParams({
    imdbId: ref.imdbId,
    tmdbId: ref.tmdbId,
    title: ref.title ? cleanTitle(ref.title) : undefined,
  });

  if (pathType === "tv" && ref.season != null && ref.episode != null) {
    return `${BRIDGE_ORIGIN}/tv/${encodeURIComponent(idPart)}/${ref.season}/${ref.episode}${query}`;
  }
  return `${BRIDGE_ORIGIN}/${pathType}/${encodeURIComponent(idPart)}${query}`;
}

export function buildSeasonLink(ref: {
  tmdbId?: string;
  imdbId?: string;
  season: number;
  title?: string;
}): string {
  const idPart = ref.tmdbId
    ? ref.tmdbId
    : ref.imdbId
      ? ref.imdbId
      : "unknown";
  const query = encodeParams({
    imdbId: ref.imdbId,
    tmdbId: ref.tmdbId,
    title: ref.title ? cleanTitle(ref.title) : undefined,
  });
  return `${BRIDGE_ORIGIN}/season/${encodeURIComponent(idPart)}/${ref.season}${query}`;
}

function assignId(target: BridgeRef, rawId: string) {
  const cleaned = rawId.trim();
  if (!cleaned) return;
  if (/^tt\d+$/i.test(cleaned)) {
    target.imdbId = cleaned.toLowerCase();
  } else if (/^\d+$/.test(cleaned)) {
    target.tmdbId = cleaned;
  } else if (/^tmdb:\d+$/i.test(cleaned)) {
    target.tmdbId = cleaned.slice(5);
  }
}

/**
 * Parse any supported link or direct identifier format into a structured BridgeRef:
 * - https://nuvio.bridge/movie/<id>
 * - https://nuvio.bridge/tv/<id>/<season>/<episode>
 * - https://nuvio.bridge/season/<id>/<season>
 * - JSON string: {"tmdbId":"550","mediaType":"movie"}
 * - nuvio://movie/550 or nuvio://tv/1396/1/1
 * - tmdb:movie:550 or tmdb:tv:1396:1:1
 * - https://www.themoviedb.org/movie/550-... or /tv/1396-.../season/1/episode/1
 * - IMDb ID: tt0137523 or tt0903747:1:1
 * - Bare numeric TMDB ID: "550"
 */
export function parseBridgeLink(
  rawLink: string,
  fallbackType?: string,
): BridgeRef {
  const fallbackMediaType = normalizeMediaType(fallbackType);
  const hasTypeHint = Boolean(fallbackType && String(fallbackType).trim());
  const input = String(rawLink || "").trim();

  if (!input) {
    return { mediaType: fallbackMediaType };
  }

  // 1. JSON payload
  if (input.startsWith("{") && input.endsWith("}")) {
    try {
      const obj = JSON.parse(input);
      const ref: BridgeRef = {
        mediaType: normalizeMediaType(obj.mediaType || obj.type || fallbackType),
        season: safePositiveInt(obj.season),
        episode: safePositiveInt(obj.episode),
        title: typeof obj.title === "string" ? cleanTitle(obj.title) : undefined,
      };
      if (obj.tmdbId) ref.tmdbId = String(obj.tmdbId);
      if (obj.imdbId) ref.imdbId = String(obj.imdbId);
      if (!ref.tmdbId && !ref.imdbId && obj.id) assignId(ref, String(obj.id));
      return ref;
    } catch {
      // Fall through to URL/ID parsing
    }
  }

  // 2. Canonical bridge URL or nuvio:// URI
  const bridgeMatch = input.match(
    /^(?:https?:\/\/nuvio\.bridge|nuvio:\/\/)\/?([^?#]+)(\?[^#]*)?/i,
  );
  if (bridgeMatch) {
    const segments = bridgeMatch[1].split("/").filter(Boolean).map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
    const query = parseQueryString(bridgeMatch[2] || "");
    const ref: BridgeRef = {
      mediaType: normalizeMediaType(segments[0] === "season" ? "tv" : segments[0] || fallbackType),
      tmdbId: query.tmdbId || undefined,
      imdbId: query.imdbId || undefined,
      title: query.title ? cleanTitle(query.title) : undefined,
    };

    if (segments[1]) assignId(ref, segments[1]);

    if (segments[0]?.toLowerCase() === "season") {
      ref.mediaType = "tv";
      ref.season = safePositiveInt(segments[2]);
    } else if (ref.mediaType === "tv") {
      if (segments[2] !== undefined) ref.season = safePositiveInt(segments[2]);
      if (segments[3] !== undefined) ref.episode = safePositiveInt(segments[3]);
    }

    if (query.season !== undefined) ref.season = safePositiveInt(query.season);
    if (query.episode !== undefined) ref.episode = safePositiveInt(query.episode);
    return ref;
  }

  // 3. tmdb:<type>:<id>[:<season>[:<episode>]]
  const tmdbScheme = input.match(
    /^tmdb:(movie|tv|series):(\d+)(?::(\d+)(?::(\d+))?)?$/i,
  );
  if (tmdbScheme) {
    return {
      mediaType: normalizeMediaType(tmdbScheme[1]),
      tmdbId: tmdbScheme[2],
      season: safePositiveInt(tmdbScheme[3]),
      episode: safePositiveInt(tmdbScheme[4]),
    };
  }

  // 4. Standard TMDB website URL
  const tmdbUrl = input.match(
    /themoviedb\.org\/(movie|tv)\/(\d+)(?:[^?#]*?\/season\/(\d+)(?:\/episode\/(\d+))?)?/i,
  );
  if (tmdbUrl) {
    return {
      mediaType: normalizeMediaType(tmdbUrl[1]),
      tmdbId: tmdbUrl[2],
      season: safePositiveInt(tmdbUrl[3]),
      episode: safePositiveInt(tmdbUrl[4]),
    };
  }

  // 5. IMDb ID with optional :season:episode (Stremio format)
  const imdbMatch = input.match(/\b(tt\d{6,10})(?::(\d+):(\d+))?\b/i);
  if (imdbMatch) {
    const season = safePositiveInt(imdbMatch[2]);
    const episode = safePositiveInt(imdbMatch[3]);
    return {
      mediaType: season !== null ? "tv" : fallbackMediaType,
      imdbId: imdbMatch[1].toLowerCase(),
      season,
      episode,
      typeAmbiguous: season === null && !hasTypeHint,
    };
  }

  // 6. Bare numeric TMDB ID
  if (/^\d+$/.test(input)) {
    return {
      mediaType: fallbackMediaType,
      tmdbId: input,
    };
  }

  return {
    mediaType: fallbackMediaType,
    title: cleanTitle(input),
  };
}

export async function searchCinemeta(
  query: string,
  mediaTypes: BridgeMediaType[],
  page: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Array<{ id: string; imdbId: string; tmdbId?: string; title: string; image: string; mediaType: BridgeMediaType }>> {
  const { axios, commonHeaders } = providerContext;
  const trimmed = cleanTitle(query) || query.trim();
  if (!trimmed) return [];

  const encoded = encodeURIComponent(trimmed);
  const requests = mediaTypes.map((mediaType) => {
    const cinemetaType = mediaType === "tv" ? "series" : "movie";
    const url = `${CINEMETA_BASE}/catalog/${cinemetaType}/top/search=${encoded}.json`;
    return axios
      .get(url, { headers: commonHeaders, signal, timeout: 10000 })
      .then((res) => {
        const metas = Array.isArray(res.data?.metas) ? res.data.metas : [];
        return metas.map((m: any) => ({
          id: String(m.id || ""),
          imdbId: /^tt\d+$/i.test(String(m.id || "")) ? String(m.id) : "",
          tmdbId: m.moviedb_id ? String(m.moviedb_id) : undefined,
          title: cleanTitle(String(m.name || m.title || "")),
          image: safeImageUrl(m.poster || m.background),
          mediaType,
        }));
      })
      .catch(() => []);
  });

  const groups = await Promise.all(requests);
  const combined = groups.flat().filter((item) => item.title && (item.imdbId || item.tmdbId));

  // Deduplicate by mediaType + id
  const seen = new Set<string>();
  const deduped = combined.filter((item) => {
    const key = `${item.mediaType}:${item.imdbId || item.tmdbId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Rank exact / closer matches first (important for Vega TMDB auto-search)
  const normQuery = trimmed.toLowerCase();
  const scoreTitle = (title: string): number => {
    const t = title.toLowerCase();
    if (t === normQuery) return 0;
    if (t.startsWith(normQuery)) return 1 + (t.length - normQuery.length) / 1000;
    if (t.includes(normQuery)) return 2 + (t.length - normQuery.length) / 1000;
    return 3;
  };
  deduped.sort((a, b) => scoreTitle(a.title) - scoreTitle(b.title));

  const pageSize = 20;
  const start = Math.max(0, (Math.max(1, page) - 1) * pageSize);
  return deduped.slice(start, start + pageSize);
}

export async function getCinemetaTop(
  mediaType: BridgeMediaType,
  page: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Array<{ imdbId: string; tmdbId?: string; title: string; image: string; mediaType: BridgeMediaType }>> {
  const { axios, commonHeaders } = providerContext;
  const cinemetaType = mediaType === "tv" ? "series" : "movie";
  const skip = Math.max(0, (Math.max(1, page) - 1) * 20);
  const url =
    skip > 0
      ? `${CINEMETA_BASE}/catalog/${cinemetaType}/top/skip=${skip}.json`
      : `${CINEMETA_BASE}/catalog/${cinemetaType}/top.json`;

  const res = await axios.get(url, {
    headers: commonHeaders,
    signal,
    timeout: 10000,
  });
  const metas = Array.isArray(res.data?.metas) ? res.data.metas : [];

  return metas
    .slice(0, 20)
    .map((m: any) => ({
      imdbId: /^tt\d+$/i.test(String(m.id || "")) ? String(m.id) : "",
      tmdbId: m.moviedb_id ? String(m.moviedb_id) : undefined,
      title: cleanTitle(String(m.name || m.title || "")),
      image: safeImageUrl(m.poster || m.background),
      mediaType,
    }))
    .filter((item: any) => item.title && (item.imdbId || item.tmdbId));
}

export async function fetchCinemetaMeta(
  imdbId: string,
  mediaType: BridgeMediaType,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<NormalizedMeta | null> {
  const { axios, commonHeaders } = providerContext;
  const cinemetaType = mediaType === "tv" ? "series" : "movie";
  const url = `${CINEMETA_BASE}/meta/${cinemetaType}/${encodeURIComponent(imdbId)}.json`;

  try {
    const res = await axios.get(url, {
      headers: commonHeaders,
      signal,
      timeout: 10000,
    });
    const meta = res.data?.meta;
    if (!meta) return null;

    return {
      title: cleanTitle(String(meta.name || meta.title || "")) || String(meta.name || imdbId),
      synopsis: String(meta.description || meta.overview || ""),
      image: safeImageUrl(meta.background || meta.poster),
      poster: isValidHttpUrl(meta.poster) ? meta.poster : undefined,
      logo: isValidHttpUrl(meta.logo) ? meta.logo : undefined,
      imdbId: String(meta.imdb_id || meta.id || imdbId),
      tmdbId: meta.moviedb_id ? String(meta.moviedb_id) : "",
      mediaType,
      vegaType: mediaType === "tv" ? "series" : "movie",
      tags: Array.isArray(meta.genres) ? meta.genres.map(String) : undefined,
      cast: Array.isArray(meta.cast) ? meta.cast.map(String) : undefined,
      rating: meta.imdbRating ? String(meta.imdbRating) : undefined,
      videos: Array.isArray(meta.videos) ? meta.videos : undefined,
    };
  } catch {
    return null;
  }
}

export async function searchTmdbOptional(
  query: string,
  apiKey: string,
  page: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Array<{ imdbId: string; tmdbId: string; title: string; image: string; mediaType: BridgeMediaType }>> {
  if (!apiKey) return [];
  const { axios, commonHeaders } = providerContext;
  const url = `${TMDB_BASE}/search/multi?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(cleanTitle(query) || query)}&page=${Math.max(1, page)}&include_adult=false`;

  try {
    const res = await axios.get(url, {
      headers: commonHeaders,
      signal,
      timeout: 10000,
    });
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return results
      .filter((r: any) => r.media_type === "movie" || r.media_type === "tv")
      .map((r: any) => ({
        imdbId: "",
        tmdbId: String(r.id),
        title: cleanTitle(String(r.title || r.name || "")),
        image: safeImageUrl(r.poster_path ? `${TMDB_IMG_BASE}${r.poster_path}` : undefined),
        mediaType: r.media_type as BridgeMediaType,
      }))
      .filter((item: any) => item.title && item.tmdbId);
  } catch {
    return [];
  }
}

export async function fetchTmdbMetaOptional(
  tmdbId: string,
  mediaType: BridgeMediaType,
  apiKey: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<NormalizedMeta | null> {
  if (!apiKey || !tmdbId) return null;
  const { axios, commonHeaders } = providerContext;
  const pathType = mediaType === "tv" ? "tv" : "movie";
  const url = `${TMDB_BASE}/${pathType}/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(apiKey)}&append_to_response=external_ids,credits`;

  try {
    const res = await axios.get(url, {
      headers: commonHeaders,
      signal,
      timeout: 10000,
    });
    const d = res.data;
    if (!d || !d.id) return null;

    const videos: CinemetaVideo[] = [];
    if (mediaType === "tv" && Array.isArray(d.seasons)) {
      for (const s of d.seasons) {
        const sNum = Number(s.season_number);
        const epCount = Number(s.episode_count || 0);
        if (!Number.isFinite(sNum) || sNum < 0) continue;
        for (let ep = 1; ep <= epCount; ep++) {
          videos.push({ season: sNum, episode: ep, title: `Episode ${ep}` });
        }
      }
    }

    const cast = Array.isArray(d.credits?.cast)
      ? d.credits.cast.slice(0, 10).map((c: any) => String(c.name || "")).filter(Boolean)
      : undefined;

    return {
      title: cleanTitle(String(d.title || d.name || "")) || String(d.title || d.name || tmdbId),
      synopsis: String(d.overview || ""),
      image: safeImageUrl(
        d.backdrop_path
          ? `${TMDB_BG_BASE}${d.backdrop_path}`
          : d.poster_path
            ? `${TMDB_IMG_BASE}${d.poster_path}`
            : undefined,
      ),
      poster: d.poster_path ? `${TMDB_IMG_BASE}${d.poster_path}` : undefined,
      imdbId: String(d.imdb_id || d.external_ids?.imdb_id || ""),
      tmdbId: String(d.id),
      mediaType,
      vegaType: mediaType === "tv" ? "series" : "movie",
      tags: Array.isArray(d.genres) ? d.genres.map((g: any) => String(g.name || "")).filter(Boolean) : undefined,
      cast,
      rating: d.vote_average ? String(Number(d.vote_average).toFixed(1)) : undefined,
      videos: videos.length > 0 ? videos : undefined,
    };
  } catch {
    return null;
  }
}

const WIKIDATA_ENDPOINT = "https://query.wikidata.org/sparql";
// Wikidata rejects generic browser user agents, so use a descriptive one.
const WIKIDATA_HEADERS: Record<string, string> = {
  "User-Agent": "vega-providers/1.0 (nuvio-bridge)",
  Accept: "application/sparql-results+json",
};
const WIKIDATA_CACHE_PREFIX = "nuvio_wikidata:";
const WIKIDATA_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WIKIDATA_EMPTY_CACHE_TTL_MS = 5 * 60 * 1000;
const WIKIDATA_RETRY_DELAYS_MS = [800, 1800];

const wikidataMemoryCache = new Map<
  string,
  { rows: Array<Record<string, string>>; expiresAt: number }
>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(error: any, attempt: number): number {
  const retryAfter = Number(error?.response?.headers?.["retry-after"]);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 3000);
  }
  return WIKIDATA_RETRY_DELAYS_MS[attempt] ?? WIKIDATA_RETRY_DELAYS_MS[WIKIDATA_RETRY_DELAYS_MS.length - 1];
}

async function runWikidataQuery(
  sparql: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<Array<Record<string, string>>> {
  const now = Date.now();
  const cacheKey = `${WIKIDATA_CACHE_PREFIX}${sparql}`;

  const mem = wikidataMemoryCache.get(cacheKey);
  if (mem && mem.expiresAt > now) {
    return mem.rows;
  }

  const kvStore = providerContext.kvStore;
  if (kvStore && typeof kvStore.get === "function") {
    try {
      const stored = await kvStore.get<{ rows: Array<Record<string, string>>; expiresAt: number }>(
        cacheKey,
      );
      if (stored && Array.isArray(stored.rows) && stored.expiresAt > now) {
        wikidataMemoryCache.set(cacheKey, { rows: stored.rows, expiresAt: stored.expiresAt });
        return stored.rows;
      }
    } catch {
      // Ignore cache read failures and continue with a live lookup.
    }
  }

  for (let attempt = 0; attempt <= WIKIDATA_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await providerContext.axios.get(WIKIDATA_ENDPOINT, {
        params: { query: sparql, format: "json" },
        headers: WIKIDATA_HEADERS,
        signal,
        timeout: 8000,
      });
      const bindings = res.data?.results?.bindings;
      const rows: Array<Record<string, string>> = Array.isArray(bindings)
        ? bindings.map((row: any) => {
            const out: Record<string, string> = {};
            for (const key of Object.keys(row || {})) {
              if (row[key] && typeof row[key].value === "string") {
                out[key] = row[key].value;
              }
            }
            return out;
          })
        : [];

      // Non-empty results rarely change; empty results may be due to missing
      // data, so keep them only for a short time.
      const ttlMs = rows.length > 0 ? WIKIDATA_CACHE_TTL_MS : WIKIDATA_EMPTY_CACHE_TTL_MS;
      const expiresAt = Date.now() + ttlMs;
      wikidataMemoryCache.set(cacheKey, { rows, expiresAt });
      if (kvStore && typeof kvStore.set === "function") {
        try {
          await kvStore.set(cacheKey, { rows, expiresAt });
        } catch {
          // Ignore cache write failures.
        }
      }
      return rows;
    } catch (err) {
      const status = (err as any)?.response?.status;
      if (status === 429 && attempt < WIKIDATA_RETRY_DELAYS_MS.length && !signal?.aborted) {
        await sleep(getRetryDelayMs(err, attempt));
        continue;
      }
      break;
    }
  }

  // Failed lookups are not cached so a later call can try again.
  return [];
}

/**
 * Keyless IMDb ID -> type + TMDB ID lookup via Wikidata (P345 -> P4947/P4983).
 * Fixes ambiguous Cinemeta results where an IMDb ID exists under both the
 * movie and the series lookup with different titles.
 */
export async function resolveImdbIdInfo(
  imdbId: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<{ mediaType: BridgeMediaType; tmdbId?: string } | null> {
  const clean = String(imdbId || "").trim().toLowerCase();
  if (!/^tt\d+$/.test(clean)) return null;
  const sparql = `SELECT ?movieTmdb ?tvTmdb WHERE { ?item wdt:P345 "${clean}". OPTIONAL { ?item wdt:P4947 ?movieTmdb. } OPTIONAL { ?item wdt:P4983 ?tvTmdb. } } LIMIT 5`;
  const rows = await runWikidataQuery(sparql, providerContext, signal);
  const tvRow = rows.find((r) => r.tvTmdb);
  if (tvRow) return { mediaType: "tv", tmdbId: tvRow.tvTmdb };
  const movieRow = rows.find((r) => r.movieTmdb);
  if (movieRow) return { mediaType: "movie", tmdbId: movieRow.movieTmdb };
  return null;
}

async function fetchCinemetaMetaForImdb(
  imdbId: string,
  ref: BridgeRef,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<NormalizedMeta | null> {
  if (ref.typeAmbiguous) {
    const info = await resolveImdbIdInfo(imdbId, providerContext, signal);
    if (info) {
      const meta = await fetchCinemetaMeta(imdbId, info.mediaType, providerContext, signal);
      if (meta) {
        if (!meta.tmdbId && info.tmdbId) meta.tmdbId = info.tmdbId;
        return meta;
      }
    }
  }

  const primary = await fetchCinemetaMeta(imdbId, ref.mediaType, providerContext, signal);
  if (primary || !ref.typeAmbiguous) return primary;

  // Without a type hint and no Wikidata answer, try the other Cinemeta type.
  const otherType: BridgeMediaType = ref.mediaType === "tv" ? "movie" : "tv";
  return fetchCinemetaMeta(imdbId, otherType, providerContext, signal);
}

/**
 * Keyless TMDB ID -> IMDb ID lookup using Wikidata (P4947 movies, P4983 TV).
 * Used when only a TMDB ID is available and no TMDB API key is configured.
 */
export async function resolveTmdbToImdb(
  tmdbId: string,
  mediaType: BridgeMediaType,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!/^\d+$/.test(String(tmdbId || "").trim())) return null;
  const property = mediaType === "tv" ? "P4983" : "P4947";
  const sparql = `SELECT ?imdb WHERE { ?item wdt:${property} "${tmdbId}". ?item wdt:P345 ?imdb. } LIMIT 1`;
  const rows = await runWikidataQuery(sparql, providerContext, signal);
  const imdb = rows.find((r) => r.imdb)?.imdb || "";
  return /^tt\d+$/i.test(imdb) ? imdb.toLowerCase() : null;
}

export async function resolveImdbToTmdb(
  imdbId: string,
  mediaType: BridgeMediaType,
  apiKey: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!imdbId) return null;

  // 1. Keyless primary: Cinemeta returns moviedb_id directly for most movies & series
  const cinemeta = await fetchCinemetaMeta(imdbId, mediaType, providerContext, signal);
  if (cinemeta?.tmdbId) {
    return cinemeta.tmdbId;
  }

  // Try opposite type if caller guessed movie vs tv incorrectly
  const otherType: BridgeMediaType = mediaType === "tv" ? "movie" : "tv";
  const otherMeta = await fetchCinemetaMeta(imdbId, otherType, providerContext, signal);
  if (otherMeta?.tmdbId) {
    return otherMeta.tmdbId;
  }

  // 2. Optional TMDB API key fallback
  if (apiKey) {
    try {
      const url = `${TMDB_BASE}/find/${encodeURIComponent(imdbId)}?api_key=${encodeURIComponent(apiKey)}&external_source=imdb_id`;
      const res = await providerContext.axios.get(url, {
        headers: providerContext.commonHeaders,
        signal,
        timeout: 10000,
      });
      const movieHit = res.data?.movie_results?.[0];
      const tvHit = res.data?.tv_results?.[0];
      if (mediaType === "tv" && tvHit?.id) return String(tvHit.id);
      if (mediaType === "movie" && movieHit?.id) return String(movieHit.id);
      if (movieHit?.id) return String(movieHit.id);
      if (tvHit?.id) return String(tvHit.id);
    } catch {
      // ignore and return null
    }
  }

  return null;
}

/**
 * Resolve full metadata for `getMeta`, trying keyless Cinemeta first and
 * optional TMDB API key fallback when needed.
 */
export async function resolveMetadata(
  ref: BridgeRef,
  apiKey: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<NormalizedMeta> {
  // If we have an IMDb ID, Cinemeta is fast, keyless, and gives moviedb_id + full episodes
  if (ref.imdbId) {
    const meta = await fetchCinemetaMetaForImdb(ref.imdbId, ref, providerContext, signal);
    if (meta) {
      if (!meta.tmdbId && ref.tmdbId) meta.tmdbId = ref.tmdbId;
      return meta;
    }
  }

  // Keyless TMDB ID -> IMDb ID resolution when only a TMDB ID is available
  if (ref.tmdbId && !ref.imdbId && !apiKey) {
    const resolvedImdb = await resolveTmdbToImdb(ref.tmdbId, ref.mediaType, providerContext, signal);
    if (resolvedImdb) {
      const meta = await fetchCinemetaMeta(resolvedImdb, ref.mediaType, providerContext, signal);
      if (meta) {
        if (!meta.tmdbId) meta.tmdbId = ref.tmdbId;
        return meta;
      }
    }
  }

  // If we have a TMDB ID and optional API key, fetch directly from TMDB
  if (ref.tmdbId && apiKey) {
    const tmdbMeta = await fetchTmdbMetaOptional(ref.tmdbId, ref.mediaType, apiKey, providerContext, signal);
    if (tmdbMeta) {
      if (tmdbMeta.imdbId && tmdbMeta.mediaType === "tv" && !tmdbMeta.videos) {
        const cin = await fetchCinemetaMeta(tmdbMeta.imdbId, "tv", providerContext, signal);
        if (cin?.videos) tmdbMeta.videos = cin.videos;
      }
      return tmdbMeta;
    }
  }

  // Keyless fallback when only title or tmdbId is provided: search Cinemeta by title
  if (ref.title) {
    const hits = await searchCinemeta(ref.title, [ref.mediaType], 1, providerContext, signal);
    const exact = ref.tmdbId
      ? hits.find((h) => h.tmdbId === ref.tmdbId)
      : hits[0];
    if (exact?.imdbId) {
      const meta = await fetchCinemetaMeta(exact.imdbId, ref.mediaType, providerContext, signal);
      if (meta) {
        if (!meta.tmdbId && ref.tmdbId) meta.tmdbId = ref.tmdbId;
        return meta;
      }
    }
  }

  // Minimal valid fallback so Vega still opens the title and calls getStream with tmdbId
  return {
    title: ref.title || (ref.tmdbId ? `TMDB ${ref.tmdbId}` : ref.imdbId || "Unknown Title"),
    synopsis: "Metadata loaded via Nuvio Bridge.",
    image: FALLBACK_IMAGE,
    imdbId: ref.imdbId || "",
    tmdbId: ref.tmdbId || "",
    mediaType: ref.mediaType,
    vegaType: ref.mediaType === "tv" ? "series" : "movie",
  };
}

export async function fetchTmdbSeasonEpisodesOptional(
  tmdbId: string,
  season: number,
  apiKey: string,
  providerContext: ProviderContext,
  signal?: AbortSignal,
): Promise<CinemetaVideo[]> {
  if (!apiKey || !tmdbId) return [];
  const url = `${TMDB_BASE}/tv/${encodeURIComponent(tmdbId)}/season/${season}?api_key=${encodeURIComponent(apiKey)}`;
  try {
    const res = await providerContext.axios.get(url, {
      headers: providerContext.commonHeaders,
      signal,
      timeout: 10000,
    });
    const episodes = Array.isArray(res.data?.episodes) ? res.data.episodes : [];
    return episodes.map((ep: any) => ({
      season: Number(ep.season_number ?? season),
      episode: Number(ep.episode_number),
      title: String(ep.name || `Episode ${ep.episode_number}`),
      overview: ep.overview ? String(ep.overview) : undefined,
      thumbnail: ep.still_path ? `${TMDB_IMG_BASE}${ep.still_path}` : undefined,
    }));
  } catch {
    return [];
  }
}
