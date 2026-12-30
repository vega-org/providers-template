import { EpisodeLink, ProviderContext } from "../types";
import { resolveBridgeConfig } from "./lib/configResolver";
import {
  buildBridgeLink,
  CinemetaVideo,
  fetchCinemetaMeta,
  fetchTmdbSeasonEpisodesOptional,
  isValidHttpUrl,
  parseBridgeLink,
} from "./lib/metadata";

export const getEpisodes = async function ({
  url,
  providerContext,
}: {
  url: string;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  const cfg = await resolveBridgeConfig(providerContext);
  const ref = parseBridgeLink(url, "series");
  const season = ref.season != null ? ref.season : 1;

  let videos: CinemetaVideo[] = [];
  let tmdbId = ref.tmdbId || "";
  const imdbId = ref.imdbId || "";

  if (imdbId) {
    const meta = await fetchCinemetaMeta(imdbId, "tv", providerContext);
    if (meta?.tmdbId && !tmdbId) tmdbId = meta.tmdbId;
    if (Array.isArray(meta?.videos)) {
      videos = meta.videos.filter((v) => Number(v.season) === season);
    }
  }

  if (videos.length === 0 && tmdbId && cfg.TMDB_API_KEY) {
    videos = await fetchTmdbSeasonEpisodesOptional(
      tmdbId,
      season,
      cfg.TMDB_API_KEY,
      providerContext,
    );
  }

  const normalized = videos
    .map((v) => {
      const epNum = Number(v.episode ?? v.number);
      if (!Number.isFinite(epNum) || epNum <= 0) return null;
      const rawTitle = String(v.name || v.title || "").trim();
      const title =
        rawTitle && rawTitle.toLowerCase() !== `episode ${epNum}`
          ? `Episode ${epNum}: ${rawTitle}`
          : `Episode ${epNum}`;
      const ep: EpisodeLink = {
        title,
        link: buildBridgeLink({
          mediaType: "tv",
          tmdbId: tmdbId || undefined,
          imdbId: imdbId || undefined,
          season,
          episode: epNum,
          title: ref.title,
        }),
      };
      if (v.overview || v.description) {
        ep.description = String(v.overview || v.description);
      }
      if (isValidHttpUrl(v.thumbnail)) {
        ep.image = v.thumbnail;
      }
      return ep;
    })
    .filter((ep): ep is EpisodeLink => ep !== null)
    .sort((a, b) => {
      const aNum = parseInt(a.title.replace(/\D+/g, ""), 10) || 0;
      const bNum = parseInt(b.title.replace(/\D+/g, ""), 10) || 0;
      return aNum - bNum;
    });

  // Fallback so playback is still possible if episode metadata is unavailable
  if (normalized.length === 0) {
    return [
      {
        title: `Season ${season} Episode 1`,
        link: buildBridgeLink({
          mediaType: "tv",
          tmdbId: tmdbId || undefined,
          imdbId: imdbId || undefined,
          season,
          episode: 1,
          title: ref.title,
        }),
      },
    ];
  }

  return normalized;
};
