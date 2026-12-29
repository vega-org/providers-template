import { Post, ProviderContext } from "../types";
import { resolveBridgeConfig } from "./lib/configResolver";
import {
  BridgeMediaType,
  buildBridgeLink,
  cleanTitle,
  getCinemetaTop,
  parseBridgeLink,
  resolveMetadata,
  searchCinemeta,
  searchTmdbOptional,
} from "./lib/metadata";

export const getPosts = async function ({
  filter,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  filter: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const mediaType: BridgeMediaType =
    String(filter || "").toLowerCase().includes("series") ||
    String(filter || "").toLowerCase().includes("tv")
      ? "tv"
      : "movie";

  const items = await getCinemetaTop(mediaType, page || 1, providerContext, signal);
  return items.map((item) => ({
    title: cleanTitle(item.title) || item.title,
    link: buildBridgeLink({
      mediaType: item.mediaType,
      tmdbId: item.tmdbId,
      imdbId: item.imdbId,
      title: item.title,
    }),
    image: item.image,
    provider: providerValue,
  }));
};

export const getSearchPosts = async function ({
  searchQuery,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const query = String(searchQuery || "").trim();
  if (!query) return [];

  const cfg = await resolveBridgeConfig(providerContext);

  // Direct ID lookup (e.g., Vega passing "tt0137523", "tmdb:550", or bridge URL)
  if (
    /^tt\d{6,10}$/i.test(query) ||
    /^tmdb:(movie|tv|series):\d+/i.test(query) ||
    /^nuvio:\/\//i.test(query) ||
    /nuvio\.bridge/i.test(query) ||
    /themoviedb\.org\/(movie|tv)\/\d+/i.test(query)
  ) {
    const ref = parseBridgeLink(query);
    const meta = await resolveMetadata(ref, cfg.TMDB_API_KEY, providerContext, signal);
    return [
      {
        title: cleanTitle(meta.title) || meta.title,
        link: buildBridgeLink({
          mediaType: meta.mediaType,
          tmdbId: meta.tmdbId || undefined,
          imdbId: meta.imdbId || undefined,
          title: meta.title,
        }),
        image: meta.poster || meta.image,
        provider: providerValue,
      },
    ];
  }

  // Primary: free keyless Cinemeta search (movies + series)
  let results = await searchCinemeta(
    query,
    ["movie", "tv"],
    page || 1,
    providerContext,
    signal,
  );

  // Optional fallback if user configured TMDB_API_KEY and Cinemeta returned nothing
  if (results.length === 0 && cfg.TMDB_API_KEY) {
    const tmdbResults = await searchTmdbOptional(
      query,
      cfg.TMDB_API_KEY,
      page || 1,
      providerContext,
      signal,
    );
    results = tmdbResults.map((r) => ({ ...r, id: r.tmdbId }));
  }

  return results.map((item) => ({
    title: cleanTitle(item.title) || item.title,
    link: buildBridgeLink({
      mediaType: item.mediaType,
      tmdbId: item.tmdbId,
      imdbId: item.imdbId,
      title: item.title,
    }),
    image: item.image,
    provider: providerValue,
  }));
};
