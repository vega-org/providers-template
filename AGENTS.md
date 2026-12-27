# Vega App Provider - AI Agent Instructions

You are an AI coding assistant helping a developer build a "Provider" (extension) for the Vega App.
A Provider is a scraping module that extracts catalog, metadata, streaming, and episode information from a specific movie/TV show streaming website.

For a new provider or a port, use the [Create a Vega Provider skill](.agents/skills/create-vega-provider/SKILL.md) (`$create-vega-provider`) for the workflow and bundle checks.

Follow these strict rules and conventions when creating or modifying a provider:

## 1. Directory Structure & `manifest.json`
Each provider MUST be placed in its own folder under `providers/` (e.g., `providers/myProvider/`).
A complete regular provider consists of up to 6 files:
- `catalog.ts` (Required when capability includes `catalog`)
- `meta.ts` (Required when capability includes `stream`)
- `posts.ts` (Required when capability includes `stream`; optional for catalog-only extensions if `getPosts` is exported from `catalog.ts`)
- `stream.ts` (Required when capability includes `stream`)
- `episodes.ts` (Optional - only needed if episodes must be fetched dynamically)
- `settings.ts` (Optional - exports `getSettingsSchema`, and `onSettingsAction` if using `type: "button"` fields)

Every provider folder must have a matching entry in `manifest.json` (where `value` matches the folder name exactly):
- **Source display name:**
  - Backward-compatible array format: prepend `{ "type": "source", "name": "My Source", "disabled": true }` (omits `value` so older apps skip it safely).
  - Object format (newer builds / local bundles only; older apps expect a top-level array): `{ "name": "My Source", "providers": [...] }`.
- **Optional manifest flags:**
  - `"adult": true` — marks 18+ providers (compatible Vega Mobile builds show an 18+ badge and honor **Hide 18+ providers**).
  - `"disableCache": true` — opts this provider out of Vega Mobile catalog/info/episode/feed/stream caching (see [docs/mobile-feedback-and-cache.md](docs/mobile-feedback-and-cache.md)).
  - `"hasSettings": true` — required when `settings.ts` is present.
  - `"moduleVersionHeader": true` — indicates built `dist/` files include `// @vega-provider <value>` and `// @vega-version <version>` headers (stamped automatically by `npm run build` via `provider-build-metadata.js`).
  - `"linkIdentity": { "titleField", "titlePrefix", "episodeField?", "episodePrefix?", "seriesSeparator?" }` — declarative (no regex/code) identity rule for matching equivalent stringified JSON title/episode links across catalogs in Watch Progress / Continue Watching.
  - `"capabilities"` — subset of `["catalog", "stream", "search"]`. Omitting `capabilities` preserves regular provider behavior. Catalog-only extensions use `"capabilities": ["catalog"]` and appear only in Extensions and Feed. See [docs/provider-capabilities.md](docs/provider-capabilities.md).

## 2. API Signatures & Types
ALWAYS import types from `../types`. Do NOT define your own types for the core returns.

### `catalog.ts`
Export `catalog` and optionally `genres`.
Each catalog item can optionally declare `hero`, `filters`, and `customFilters` (see [docs/provider-capabilities.md](docs/provider-capabilities.md)).
Single-file catalog-only extensions may also export `getPosts`, optional `getDetails`, and optional `getSearchPosts` directly from `catalog.ts`.
```ts
export const catalog = [
  { title: "Popular Movies", filter: "/category/popular-movies" },
];
```

### `posts.ts`
Export `getPosts` and `getSearchPosts`.
Posts can include an optional direct video or GIF preview (see [docs/hold-to-preview.md](docs/hold-to-preview.md)) and optional metadata/IDs (`id`, `type`, `year`, `rating`, `background`, `logo`, `description`, `genres`, `isAnime`, `ids`) for Feed hero enrichment and import matching.
```ts
import { Post, ProviderContext } from "../types";

export const getPosts = async function ({ filter, page, filters, providerValue, signal, providerContext }): Promise<Post[]> {
  const { axios, cheerio } = providerContext;
  // Use `filter`, `page`, and optional `filters` (including `filters.custom`) to scrape a list of posts
  // Return array of `{ title, link, image }` (plus optional metadata/IDs)
};

export const getSearchPosts = async function ({ searchQuery, page, providerValue, signal, providerContext }): Promise<Post[]> {
  // Use `searchQuery` and `page` to scrape search results
};
```

### `meta.ts`
Export `getMeta`.
```ts
import { Info, ProviderContext } from "../types";

export const getMeta = async function ({ link, providerContext }): Promise<Info> {
  const { axios, cheerio } = providerContext;
  // Scrape the movie/show page
  // `type` must be "movie" or "series"
  // `imdbId`: extract if possible (for Cinemeta enrichment), or pass "" when unavailable
  // Optional fields: `poster`, `logo`, `isAnime`, `tmdbId` (number | string), `quickDownload`, `tags`, `cast`, `rating`, `webUrl`
  // `linkList` defines the available media (see LinkList rules below).
  return { title, synopsis, image, imdbId, type, linkList };
};
```

### `stream.ts`
Export `getStream`.
```ts
import { Stream, ProviderContext } from "../types";

export const getStream = async function ({ link, type, signal, providerContext, isDownload }): Promise<Stream[]> {
  const { axios, cheerio, commonHeaders } = providerContext;
  // Scrape and resolve the final video files (e.g., .m3u8, .mp4, .mkv, .mpd)
  // - If isDownload is true: sort download-optimized / download-only servers first
  // - If isDownload is false/undefined: sort streaming-optimized servers first
  // - Return all applicable servers; omit DRM streams when isDownload is true
  // Optional Stream fields: `quality`, `tag`, `tags`, `headers`, `subtitles`, `skip`, `drm`
  return [{ server, link, type, quality }];
};
```
- Optional `ProviderType` hints: `nonStreamableServer?: string[]` and `nonDownloadableServer?: string[]`.
- `SkipInterval`: `{ title?: string; from: number; to: number }` (seconds) on `Stream`, `directLinks[]`, or `EpisodeLink`.

### DRM streams (`stream.ts`)
- Import `Stream` / `StreamDrm` from `../types`; return optional JSON-serializable `drm` on each stream.
- Read [docs/provider-drm.md](docs/provider-drm.md) for ClearKey and license-server examples and platform limits.
- Inline ClearKey uses `type: "clearkey"` and `clearKeys: { [hexKeyId]: hexKey }`; IDs and keys are 32-character hexadecimal strings. Multiple keys are supported.
- License-based DRM uses `type` and an HTTP(S) `licenseServer`. Keep `drm.headers` (license requests) separate from stream `headers` (media requests).
- Use either `clearKeys` or `licenseServer`. Do not return license callback functions or import native DRM libraries into providers.
- DRM is playback-only: when `isDownload` is true, omit DRM streams; return an empty array if no downloadable sources remain. The app also filters DRM streams from downloads.
- Refresh expiring URLs/cookies during `getStream`; never log DRM keys or license tokens.
- Requires a DRM-capable Vega mobile build. Inline ClearKey DASH targets Android / Android TV; do not assume support in older apps, iOS, casting, or offline downloads.

### Download options (`stream.ts`)
- Import `DownloadOption`, `DownloadTrack`, and `DownloadByteRange` from `../types` and return optional `downloadOptions` alongside `link` and `type` (which remain the playback source and legacy fallback for older app versions).
- Read [docs/download-options.md](docs/download-options.md) for HLS (`link`, `variantLink`, `audioLink`) and clear DASH/CMAF (`tracks`, optional `initRange`/`range`) examples.
- Keep each option's `id` stable across signed URL refreshes. Omit `downloadOptions` to keep automatic selection; returning a single option skips the picker automatically.

### `episodes.ts` (Optional)
Export `getEpisodes`.
```ts
import { EpisodeLink, ProviderContext } from "../types";

export const getEpisodes = async function ({ url, providerContext }): Promise<EpisodeLink[]> {
  // Used for fetching episode lists dynamically for a selected season
  // Return array of `{ title, link }` (plus optional `seasonNumber`, `episodeNumber`, `description`, `image`, `quickDownload`, `skip`)
};
```

## 3. LinkList & Tracking Rules (`meta.ts` / `episodes.ts`)
The `linkList` array in `meta.ts` tells the Vega app what media is available.
- For **Movies**:
  ```ts
  linkList: [
    { title: "Movie", quality: "1080p", directLinks: [{ title: "Movie", link: streamLink, type: "movie" }] }
  ]
  ```
- For **Series (Static)**: If you can scrape all episodes on the main page, populate `directLinks`.
  ```ts
  linkList: [
    {
      title: "Season 1",
      seasonNumber: 1,
      directLinks: [
        { title: "Episode 1", link: ep1Link, type: "series", seasonNumber: 1, episodeNumber: 1 },
        { title: "Episode 2", link: ep2Link, type: "series", seasonNumber: 1, episodeNumber: 2 }
      ]
    }
  ]
  ```
- For **Series (Dynamic)**: If each season requires an extra HTTP request, OMIT `directLinks` entirely and provide an `episodesLink`. The Vega app will call `episodes.ts` using the `episodesLink` to load the episodes.
  ```ts
  linkList: [
    { title: "Season 1", seasonNumber: 1, episodesLink: season1Link },
    { title: "Season 2", seasonNumber: 2, episodesLink: season2Link }
  ]
  ```
- **Tracking metadata:** Set `Info.isAnime: true` for anime titles and `Info.tmdbId` (`number | string`) when known. Set `seasonNumber` / `episodeNumber` on `Link`, `directLinks[]`, and `EpisodeLink` whenever returned by the API. When parsing titles/IDs with regex because no structured episode fields exist, **only return numbers when confident** — omit rather than guess so tracking never records the wrong episode.
- **Quick download:** Set optional `quickDownload?: boolean` on `Info`, `Link`, `directLinks[]`, or `EpisodeLink` to control Quick Download behavior.

## 4. Sandbox Environment & Limits
In Vega Mobile, provider modules run inside an isolated **Web Worker inside a WebView**:
- **NO THIRD-PARTY LIBRARIES OR NODE BUILT-INS:** Do NOT install or import NPM libraries or Node built-ins (`fs`, `path`, `child_process`, etc.). `require()` is stubbed to `() => ({})`.
- **SHADOWED GLOBALS:** `globalThis`, `self`, `postMessage`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `BroadcastChannel`, `indexedDB`, `caches`, and `importScripts` are passed as `undefined`. Guard any `globalThis` access; prefer `providerContext.kvStore` for persistent state.
- **INJECTED CONTEXT ONLY:** Use `providerContext` (`axios`, `cheerio`, `commonHeaders`, `kvStore`, `openWebView`, and optional `getCookies` / `toast` — see [docs/mobile-feedback-and-cache.md](docs/mobile-feedback-and-cache.md)). Do NOT rely on Node-only `Buffer` or WebCrypto APIs without guards/fallbacks.
- **TIMEOUT:** Invocations time out at **`120_000ms` (120s)**. Never build long serial fallback waterfalls — run independent fallback probes concurrently with bounded per-request timeouts and pass `signal` through to requests.
- **SERIALIZATION & LOGS:** Return values are serialized via `JSON.parse(JSON.stringify(result ?? null))` (no functions, class instances, or circular refs). Console logs (`log`, `debug`, `info`, `warn`, `error`) are relayed to app logs and capped at **32 messages per invocation** (2,000 chars each).

## 5. How the Data Flows (Execution Order)
1. **`catalog.ts`**: The app reads `catalog` (and optional `genres` / filter configs).
2. **`posts.ts` (or `catalog.ts` for single-file catalog-only extensions)**: Calls `getPosts({ filter, page, filters })`.
3. **`getDetails()` (Optional, on `catalog.ts` or `posts.ts`)**: For catalog-only Feed hero items missing backdrop/logo/description/genres, Vega calls `getDetails({ id, link, providerValue, signal, providerContext })` before falling back to ID-based enrichment.
4. **`meta.ts` (Streaming providers)**: Calls `getMeta({ link })`. For catalog-only extensions, Vega opens the Import dialog or linked source instead.
5. **`episodes.ts` (Optional)**: For dynamic TV shows, calls `getEpisodes({ url })` with `episodesLink`.
6. **`stream.ts` (Streaming providers)**: Calls `getStream({ link, type, signal, providerContext, isDownload })`.

## 6. Dependencies and Error Handling
- Prefer `axios` and `cheerio` from `providerContext` over `fetch` or global imports so caching, redirects, headers, and interceptors work consistently.
- Always pass `commonHeaders` from `providerContext` (and `signal` where provided) when making requests.
- Use `providerContext.getCookies?.(url)` when you only want existing cookies without opening a browser. Reserve `providerContext.openWebView(url, options)` for interactive WAF/challenge solving.
- Use `throwProviderError(providerName, functionName, err)` from `../providerErrors` to throw standard errors.

## 7. Testing
- Single function: `npm run test:provider -- <providerName> <functionName> [--rebuild]`
- End-to-end: `npm test -- <providerName>`
- Unit/metadata tests: `npm run test:unit` (runs `node --test tests/provider-build-metadata.test.js`; add `tests/<provider>.test.cjs` for parser/fixture regression tests).

Always use `--rebuild` after editing TypeScript files when running `test:provider`.

## 8. Bundling
After modifying or creating a provider, build it with:
`npm run build`
This generates minified CommonJS bundles in `dist/` stamped with `// @vega-provider <value>` and `// @vega-version <version>` headers. Bump `version` in `manifest.json` so installed apps auto-update.

## 9. Advanced: Settings & Key-Value Storage

### A. Provider Settings (`settings.ts`)
Export `getSettingsSchema` (and `onSettingsAction` if defining any `type: "button"` field):
```ts
import { ProviderContext, SettingsField } from "../types";

export const getSettingsSchema = async function ({
  providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  return [
    {
      key: "preferredQuality",
      type: "select",
      label: "Preferred Quality",
      description: "Default streaming resolution",
      options: [
        { label: "Auto", value: "auto" },
        { label: "1080p", value: "1080" },
        { label: "720p", value: "720" },
      ],
      defaultValue: "auto",
    },
    {
      key: "allowedResolutions",
      type: "multiselect",
      label: "Allowed Resolutions",
      description: "Filter streams by selected resolutions",
      options: [
        { label: "4K (2160p)", value: "2160" },
        { label: "1080p", value: "1080" },
        { label: "720p", value: "720" },
      ],
      defaultValue: ["1080", "720"],
    },
    {
      key: "baseUrlOverride",
      type: "text",
      label: "Custom Domain / Mirror URL",
      placeholder: "https://my-domain.com",
      defaultValue: "",
    },
    {
      key: "autoSubtitles",
      type: "toggle",
      label: "Auto-enable subtitles",
      defaultValue: true,
    },
    {
      key: "timeoutSecs",
      type: "number",
      label: "Request Timeout (seconds)",
      defaultValue: 15,
      min: 5,
      max: 60,
    },
    {
      key: "clearCache",
      type: "button",
      label: "Clear Cache",
      buttonLabel: "Clear",
    },
  ];
};

export const onSettingsAction = async function ({
  key,
  providerContext,
}: {
  key: string;
  providerContext: ProviderContext;
}): Promise<void> {
  if (key === "clearCache") {
    await providerContext.kvStore.clear();
  }
};
```

### B. Persistent Key-Value Store (`providerContext.kvStore`)
Each provider has an isolated persistent storage instance injected into `providerContext.kvStore`:
- `await kvStore.get<T>(key: string): Promise<T | undefined>`
- `await kvStore.set(key: string, value: unknown): Promise<void>`
- `await kvStore.delete(key: string): Promise<boolean>`
- `await kvStore.keys(): Promise<string[]>`
- `await kvStore.clear(): Promise<void>`

User settings configured in the app are automatically saved under their respective `key`. Scraper functions can read them directly:
```ts
export const getStream = async function ({ link, type, signal, providerContext }): Promise<Stream[]> {
  const { axios, kvStore } = providerContext;

  const customDomain = await kvStore.get<string>("baseUrlOverride");
  const preferredQuality = await kvStore.get<string>("preferredQuality");
  const allowed = await kvStore.get<string[]>("allowedResolutions");

  let token = await kvStore.get<string>("sessionToken");
  if (!token) {
    token = await fetchToken(axios);
    await kvStore.set("sessionToken", token);
  }

  // ... implementation ...
};
```
