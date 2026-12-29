import { Info, Link, ProviderContext } from "../types";
import { resolveBridgeConfig } from "./lib/configResolver";
import {
  buildBridgeLink,
  buildSeasonLink,
  cleanTitle,
  parseBridgeLink,
  resolveMetadata,
} from "./lib/metadata";

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const cfg = await resolveBridgeConfig(providerContext);
  const ref = parseBridgeLink(link);
  const meta = await resolveMetadata(ref, cfg.TMDB_API_KEY, providerContext);

  const linkList: Link[] = [];

  if (meta.mediaType === "tv") {
    const seasonsSet = new Set<number>();
    if (Array.isArray(meta.videos)) {
      for (const v of meta.videos) {
        const s = Number(v.season);
        if (Number.isFinite(s) && s >= 0) seasonsSet.add(s);
      }
    }

    let seasons = Array.from(seasonsSet).sort((a, b) => a - b);
    // Hide season 0 (specials) when regular seasons exist
    if (seasons.some((s) => s > 0)) {
      seasons = seasons.filter((s) => s > 0);
    }
    if (seasons.length === 0) {
      seasons = [1];
    }

    for (const season of seasons) {
      linkList.push({
        title: `Season ${season}`,
        episodesLink: buildSeasonLink({
          tmdbId: meta.tmdbId || undefined,
          imdbId: meta.imdbId || undefined,
          season,
          title: meta.title,
        }),
      });
    }
  } else {
    linkList.push({
      title: "Movie",
      quality: "1080p",
      directLinks: [
        {
          title: cleanTitle(meta.title) || "Play Movie",
          link: buildBridgeLink({
            mediaType: "movie",
            tmdbId: meta.tmdbId || undefined,
            imdbId: meta.imdbId || undefined,
            title: meta.title,
          }),
          type: "movie",
        },
      ],
    });
  }

  return {
    title: cleanTitle(meta.title) || meta.title,
    synopsis: meta.synopsis,
    image: meta.image,
    poster: meta.poster,
    logo: meta.logo,
    imdbId: meta.imdbId || "",
    tmdbId: meta.tmdbId || undefined,
    type: meta.vegaType,
    tags: meta.tags,
    cast: meta.cast,
    rating: meta.rating,
    linkList,
  };
};
