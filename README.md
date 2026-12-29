<div align="center">

# Nuvio Bridge for Vega App

**A universal, Hermes-safe adapter provider that runs standard Nuvio plugins inside the Vega Android app.**

[![Providers](https://img.shields.io/badge/provider-nuvio--bridge-6366f1?style=flat-square)](./providers/nuvio-bridge)
[![Runtime](https://img.shields.io/badge/runtime-React%20Native%20%2F%20Hermes-0ea5e9?style=flat-square)](#hermes-safe-execution-modes)
[![Metadata](https://img.shields.io/badge/metadata-keyless%20Cinemeta-10b981?style=flat-square)](#configuration)
[![TypeScript](https://img.shields.io/badge/built%20with-TypeScript%20%2B%20esbuild-3178c6?style=flat-square)](./tsconfig.json)
[![Version](https://img.shields.io/badge/version-1.0.1-f59e0b?style=flat-square)](./manifest.json)

[Quick Install](#install-in-vega-app) · [Features](#features) · [Configuration](#configuration) · [Bundled Plugins](#hermes-safe-execution-modes) · [Development](#development)

</div>

---

## Overview

`nuvio-bridge` connects Vega's built-in TMDB browsing and search workflow directly to standard Nuvio `getStreams(tmdbId, mediaType, season, episode)` plugins—without manually porting each plugin to Vega.

- **Keyless by default** — Resolves TMDB/IMDb IDs and TV season/episode lists via free public Cinemeta metadata (`TMDB_API_KEY` is completely optional).
- **Zero-rewrite compatibility** — Supports both remote Nuvio repository manifests (`manifest.json` / direct `.js` URLs) and build-time bundled local plugins for guaranteed Hermes compatibility.
- **Vega-compliant output** — Compiles to standalone CommonJS modules in `dist/nuvio-bridge/` with no broken relative `require()` calls and no Node.js-only runtime built-ins.

```mermaid
flowchart LR
    Vega["Vega App<br/>(TMDB Browse / Search)"] --> Bridge["nuvio-bridge<br/>(posts · meta · episodes)"]
    Bridge -->|"Keyless Cinemeta / optional TMDB"| IDs["TMDB ID + Season / Episode"]
    IDs --> Runner["stream.js<br/>(Parallel Nuvio Runner)"]
    Runner --> Bundled["Build-time Bundled<br/>nuvio-plugins/*.js"]
    Runner --> Remote["Remote Manifest /<br/>Plugin JS URLs"]
    Bundled --> Map["Vega Stream[]<br/>(m3u8 / mp4 · quality · headers · subtitles)"]
    Remote --> Map
```

---

## Install in Vega App

1. Open the **Vega App** → **Settings** → **Extensions / Providers**.
2. Add this repository URL:
   ```text
   https://github.com/Arnav-repo/providers-template
   ```
3. Enable **Nuvio Bridge** (`nuvio-bridge`).
4. Open **Provider Settings** for `nuvio-bridge` and paste your `NUVIO_MANIFEST_URL` (or comma-separated `NUVIO_PLUGIN_URLS`).

---

## Available Providers

| Provider | ID (`value`) | Version | Settings UI | Status | Description |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Nuvio Bridge** | `nuvio-bridge` | `1.0.1` | Yes | Active | Universal Nuvio-to-Vega adapter with keyless metadata & Hermes-safe bundler |
| **EXAMPLE** | `example` | `1.0` | Yes | Active | Upstream Vega template reference provider |

---

## Features

- **Vega TMDB Integration**
  - Lightweight `catalog.js` so discovery stays in Vega's built-in TMDB screen.
  - Clean titles (strips release years, quality labels, and bracketed tags) with exact-match ranking for reliable TMDB auto-search.
  - Full support for Vega's `getSearchPosts` → `getMeta` → `getEpisodes` → `getStream` flow, plus direct `tmdbId` / `imdbId` / `mediaType` / `season` / `episode` pass-through.
- **Universal Plugin Compatibility Shim**
  - Provides isolated per-plugin `fetch` (backed by `providerContext.axios`), `axios`, `cheerio` / `cheerio-without-node-native`, `CryptoJS` (host pass-through + pure-JS `Utf8` / `Latin1` / `Hex` / `Base64` codecs), and pure-JS `atob` / `btoa`.
  - Runs plugins in parallel (`Promise.allSettled`) with per-plugin timeouts, error isolation, and in-memory + `kvStore` manifest caching.
  - Uses parameterless inner closures so top-level `const CryptoJS = require(...)` / `const cheerio = require(...)` declarations inside plugins never collide with shim globals.
- **Stream Normalization**
  - Maps Nuvio stream objects (`url`, `name`/`title`, `quality`, `headers`, `subtitles`) into Vega's `Stream[]` schema.
  - Normalizes quality labels to Vega's enum (`360`, `480`, `720`, `1080`, `2160`), filters out non-playable links (`magnet:`, `.html`, etc.), deduplicates URLs, omits DRM streams when `isDownload` is `true`, and sorts `mp4` first for downloads / `m3u8` first for streaming.

---

## Configuration

Configure defaults in [`providers/nuvio-bridge/config.ts`](./providers/nuvio-bridge/config.ts) or override them at runtime in Vega's **Provider Settings** (stored in `providerContext.kvStore`):

| Key | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `NUVIO_MANIFEST_URL` | `string` | `""` | URL to a Nuvio plugin repository `manifest.json` |
| `NUVIO_PLUGIN_URLS` | `string[]` | `[]` | Direct Nuvio `.js` plugin URLs (comma-separated in UI) |
| `ENABLED_PLUGINS` | `string[]` | `[]` | Optional allowlist of plugin IDs, names, or filenames (empty = all) |
| `PLUGIN_TIMEOUT_MS` | `number` | `12000` | Per-plugin execution timeout in milliseconds (`1000`–`60000`) |
| `INCLUDE_BUNDLED_PLUGINS` | `boolean` | `true` | Execute plugins compiled from `providers/nuvio-bridge/nuvio-plugins/` |
| `ALLOW_DYNAMIC_EXEC` | `boolean` | `true` | Dynamically execute remote manifest/URL plugins at runtime |
| `MANIFEST_CACHE_TTL_MS` | `number` | `1800000` | Cache TTL for fetched manifests and plugin scripts (30 min) |
| `TMDB_API_KEY` | `string` | `""` | Optional TMDB fallback key (leave empty for keyless Cinemeta) |

> **CryptoJS Note:** If a specific Nuvio plugin calls full cipher APIs (e.g., `AES.decrypt`, `HmacSHA256`) and the host Vega runtime does not inject `providerContext.CryptoJS`, the bridge catches the error gracefully per plugin rather than crashing.

---

## Hermes-Safe Execution Modes

React Native's **Hermes** engine may restrict `new Function` or fail to parse native `async/await` inside dynamically downloaded scripts. `nuvio-bridge` supports two modes:

1. **Dynamic Remote Mode (Zero Rebuild)**
   Set `NUVIO_MANIFEST_URL` or `NUVIO_PLUGIN_URLS` in Provider Settings. Works best with ES5/Promise-chain plugins.
2. **Build-Time Bundler Mode (Recommended for Hermes)**
   1. Drop standard Nuvio `.js` plugins into [`providers/nuvio-bridge/nuvio-plugins/`](./providers/nuvio-bridge/nuvio-plugins/).
   2. Run `npm run build` — [`scripts/bundle-nuvio-plugins.js`](./scripts/bundle-nuvio-plugins.js) automatically transpiles each plugin to ES2015 CommonJS and registers it in `generated/bundledPlugins.ts`.
   3. Commit and push the updated `dist/` directory.

See [`providers/nuvio-bridge/nuvio-plugins/README.md`](./providers/nuvio-bridge/nuvio-plugins/README.md) for the expected plugin interface.

---

## Repository Structure

```text
.
├── manifest.json                         # Vega provider registry
├── build-bundled.js                      # esbuild + terser bundler (auto-runs Nuvio bundler)
├── scripts/
│   └── bundle-nuvio-plugins.js           # Build-time ES2015 transpiler for local Nuvio plugins
├── providers/
│   ├── types.ts                          # Shared Vega provider types
│   ├── nuvio-bridge/
│   │   ├── config.ts                     # Default keyless-first configuration
│   │   ├── catalog.ts                    # Lightweight Vega catalog
│   │   ├── posts.ts                      # Search & top catalog (Cinemeta / optional TMDB)
│   │   ├── meta.ts                       # Metadata & dynamic season link builder
│   │   ├── episodes.ts                   # Dynamic season episode loader
│   │   ├── stream.ts                     # Parallel Nuvio plugin runner
│   │   ├── settings.ts                   # Vega Provider Manager settings schema
│   │   ├── lib/
│   │   │   ├── configResolver.ts         # Merges config.ts with kvStore overrides
│   │   │   ├── metadata.ts               # Keyless Cinemeta + bridge URL parser
│   │   │   ├── runtime.ts                # Nuvio shim, manifest loader & cache
│   │   │   └── mapper.ts                 # Nuvio → Vega Stream[] normalizer
│   │   ├── generated/
│   │   │   └── bundledPlugins.ts         # Auto-generated registry of bundled plugins
│   │   └── nuvio-plugins/                # Drop-in folder for local Nuvio .js plugins
│   └── example/                          # Upstream reference provider
├── dist/                                 # Compiled CommonJS outputs consumed by Vega
│   └── nuvio-bridge/
│       ├── catalog.js
│       ├── posts.js
│       ├── meta.js
│       ├── episodes.js
│       ├── stream.js
│       └── settings.js
├── docs/
│   └── provider-drm.md                   # Vega DRM authoring reference
└── tests/                                # Provider & build metadata test utilities
```

---

## Development

```bash
# Install dependencies
npm ci

# Bundle local Nuvio plugins and compile all Vega providers to dist/
npm run build

# Type-check TypeScript sources
npx tsc --noEmit

# Validate build metadata headers
node --test tests/provider-build-metadata.test.js

# Test a single provider function interactively
npm run test:provider -- nuvio-bridge getSearchPosts
```

---

## Contributing & Adding Custom Vega Providers

Standard Vega providers follow the repository template under `providers/<provider-name>/` (`catalog.ts`, `posts.ts`, `meta.ts`, `stream.ts`, plus optional `episodes.ts` and `settings.ts`). Register any new provider in `manifest.json`, run `npm run build`, and commit both source and compiled `dist/` files. For DRM stream examples, see [`docs/provider-drm.md`](./docs/provider-drm.md).
