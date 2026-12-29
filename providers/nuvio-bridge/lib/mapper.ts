import { Stream, TextTracks } from "../../types";
import { isValidHttpUrl } from "./metadata";

type VegaQuality = "360" | "480" | "720" | "1080" | "2160";

const QUALITY_RANK: Record<string, number> = {
  "2160": 5,
  "1080": 4,
  "720": 3,
  "480": 2,
  "360": 1,
};

function normalizeQuality(raw: unknown, fallbackText?: string): VegaQuality | undefined {
  const combined = `${raw ?? ""} ${fallbackText ?? ""}`.toLowerCase();
  if (/\b(2160p?|4k|uhd)\b/.test(combined)) return "2160";
  if (/\b(1080p?|fhd|full\s*hd)\b/.test(combined)) return "1080";
  if (/\b(720p?|hd)\b/.test(combined)) return "720";
  if (/\b(480p?|sd)\b/.test(combined)) return "480";
  if (/\b(360p?)\b/.test(combined)) return "360";
  return undefined;
}

function detectStreamType(url: string, rawType?: unknown): string | null {
  const lowerUrl = url.toLowerCase();
  const cleanUrl = lowerUrl.split(/[?#]/)[0];
  const explicit = String(rawType || "").toLowerCase().trim();

  // Always reject non-HTTP streaming/torrent schemes
  if (lowerUrl.startsWith("magnet:") || lowerUrl.startsWith("torrent:")) {
    return null;
  }

  // Check explicit HLS/m3u8 or query/path m3u8 markers BEFORE extension blacklist
  // (many streaming CDNs disguise HLS playlists under .jpg / .png / .php URLs)
  if (
    explicit === "m3u8" ||
    explicit === "hls" ||
    explicit.includes("mpegurl") ||
    cleanUrl.endsWith(".m3u8") ||
    lowerUrl.includes(".m3u8") ||
    lowerUrl.includes("/hls/")
  ) {
    return "m3u8";
  }

  if (
    explicit === "mp4" ||
    explicit === "mkv" ||
    explicit === "webm" ||
    explicit === "direct" ||
    explicit.includes("video/mp4") ||
    cleanUrl.endsWith(".mp4") ||
    cleanUrl.endsWith(".mkv") ||
    cleanUrl.endsWith(".webm")
  ) {
    return "mp4";
  }

  // Allow MPD/DASH if explicitly marked
  if (explicit === "mpd" || explicit === "dash" || cleanUrl.endsWith(".mpd")) {
    return "mpd";
  }

  // Reject obvious webpage/asset/subtitle files when no stream type was declared
  if (
    /\.(html?|php|aspx?|torrent|zip|rar|7z|pdf|jpg|jpeg|png|webp|srt|vtt)$/.test(cleanUrl)
  ) {
    return null;
  }

  // Default unknown direct HTTP(S) media URLs to mp4
  if (!explicit || explicit === "video" || explicit === "file") {
    return "mp4";
  }

  return "mp4";
}

function normalizeSubtitleType(
  url: string,
  rawType?: unknown,
): "application/x-subrip" | "application/ttml+xml" | "text/vtt" {
  const lowerType = String(rawType || "").toLowerCase();
  const lowerUrl = url.toLowerCase().split(/[?#]/)[0];
  if (lowerType.includes("vtt") || lowerUrl.endsWith(".vtt")) {
    return "text/vtt";
  }
  if (lowerType.includes("ttml") || lowerType.includes("xml") || lowerUrl.endsWith(".ttml")) {
    return "application/ttml+xml";
  }
  return "application/x-subrip";
}

function normalizeSubtitles(rawSubs: unknown): TextTracks | undefined {
  if (!Array.isArray(rawSubs)) return undefined;
  const tracks: TextTracks = [];
  const seen = new Set<string>();

  for (const sub of rawSubs) {
    if (!sub || typeof sub !== "object") continue;
    const s = sub as Record<string, any>;
    const uri = s.uri || s.url || s.file || s.src;
    if (!isValidHttpUrl(uri) || seen.has(uri)) continue;
    seen.add(uri);

    const language = String(s.language || s.lang || "en").trim();
    const title = String(s.title || s.label || s.name || language || "Subtitles").trim();
    tracks.push({
      title,
      language,
      type: normalizeSubtitleType(uri, s.type || s.format),
      uri,
    });
  }

  return tracks.length > 0 ? tracks : undefined;
}

function normalizeHeaders(item: Record<string, any>): Record<string, string> | undefined {
  const raw =
    item.headers ||
    item.behaviorHints?.proxyHeaders?.request ||
    item.httpHeaders;
  if (!raw || typeof raw !== "object") return undefined;

  const out: Record<string, string> = {};
  let hasAny = false;
  for (const key of Object.keys(raw)) {
    const val = raw[key];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      out[key] = String(val);
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

export function mapNuvioStreamsToVega(
  pluginName: string,
  rawStreams: unknown,
  isDownload?: boolean,
): Stream[] {
  const list = Array.isArray(rawStreams)
    ? rawStreams
    : rawStreams && Array.isArray((rawStreams as any).streams)
      ? (rawStreams as any).streams
      : [];

  const mapped: Stream[] = [];

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, any>;

    const url = item.url || item.link || item.file || item.src;
    if (!isValidHttpUrl(url)) continue;

    // DRM streams are playback-only in Vega
    if (isDownload && item.drm) continue;

    const type = detectStreamType(url, item.type || item.format);
    if (!type) continue;

    const labelParts = [item.name || item.server || item.provider, item.title]
      .filter((v) => typeof v === "string" && v.trim())
      .map((v: string) =>
        v
          .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);

    const serverLabel =
      labelParts.length > 0
        ? Array.from(new Set(labelParts)).join(" · ")
        : pluginName;

    const cleanPluginName = pluginName
      .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "")
      .trim();
    const finalServer = serverLabel
      .toLowerCase()
      .includes(cleanPluginName.toLowerCase())
      ? serverLabel
      : `[${cleanPluginName}] ${serverLabel}`;

    const quality = normalizeQuality(item.quality, `${item.name || ""} ${item.title || ""}`);
    const headers = normalizeHeaders(item);
    const subtitles = normalizeSubtitles(item.subtitles || item.tracks || item.captions);

    const stream: Stream = {
      server: finalServer.slice(0, 120),
      link: url.trim(),
      type,
    };

    if (quality) stream.quality = quality;
    if (headers) stream.headers = headers;
    if (subtitles) stream.subtitles = subtitles;
    if (item.drm && typeof item.drm === "object" && !isDownload) {
      stream.drm = item.drm;
    }

    mapped.push(stream);
  }

  return mapped;
}

export function dedupeAndSortStreams(
  streams: Stream[],
  isDownload?: boolean,
): Stream[] {
  const byKey = new Map<string, Stream>();

  for (const stream of streams) {
    const key = `${stream.type}:${stream.link}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, stream);
      continue;
    }
    // Keep whichever entry carries richer metadata
    byKey.set(key, {
      ...existing,
      quality: existing.quality || stream.quality,
      headers: existing.headers || stream.headers,
      subtitles: existing.subtitles || stream.subtitles,
    });
  }

  const deduped = Array.from(byKey.values());
  deduped.sort((a, b) => {
    if (isDownload) {
      // Download mode: direct mp4/file links first, then highest quality
      const aDirect = a.type === "mp4" ? 1 : 0;
      const bDirect = b.type === "mp4" ? 1 : 0;
      if (aDirect !== bDirect) return bDirect - aDirect;
    } else {
      // Streaming mode: HLS/m3u8 first, then highest quality
      const aHls = a.type === "m3u8" ? 1 : 0;
      const bHls = b.type === "m3u8" ? 1 : 0;
      if (aHls !== bHls) return bHls - aHls;
    }

    const qDiff =
      (QUALITY_RANK[b.quality || ""] || 0) -
      (QUALITY_RANK[a.quality || ""] || 0);
    if (qDiff !== 0) return qDiff;

    return a.server.localeCompare(b.server);
  });

  return deduped;
}
