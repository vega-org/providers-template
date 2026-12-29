# Local Bundled Nuvio Plugins

Drop standard Nuvio `.js` plugin files into this folder to bundle them at build time for **guaranteed React Native / Hermes compatibility** (zero `new Function` or `eval` needed at runtime).

When you run `npm run build`:
1. `scripts/bundle-nuvio-plugins.js` scans this directory for `.js`, `.cjs`, and `.mjs` files.
2. Each plugin is transpiled to ES2015 CommonJS (converting `async/await` and modern syntax so Hermes executes it reliably).
3. Each plugin is wrapped in an isolated factory function receiving Vega-backed shims (`fetch`, `axios`, `cheerio`, `CryptoJS`, `atob`, `btoa`, `require`).
4. The registry is written to `../generated/bundledPlugins.ts` and inlined into `dist/nuvio-bridge/stream.js`.

## Expected Nuvio Plugin Interface

```js
async function getStreams(tmdbId, mediaType, season, episode) {
  // tmdbId: string (e.g. "550")
  // mediaType: "movie" | "tv"
  // season: number | null
  // episode: number | null
  return [
    {
      name: "My Server",
      title: "1080p HLS",
      url: "https://example.com/master.m3u8",
      quality: "1080p",
      headers: { Referer: "https://example.com/" },
      subtitles: [{ lang: "en", label: "English", url: "https://example.com/en.vtt" }],
    },
  ];
}

module.exports = { getStreams };
```

> **Note:** Plugin files starting with `._` are ignored. You can filter which bundled plugins run using `ENABLED_PLUGINS` in `../config.ts` or via Provider Settings in Vega.
