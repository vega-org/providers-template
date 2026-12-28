---
name: create-vega-provider
description: Create or port a Vega content provider from a website, API, or supplied fixtures in this template or a fork. Use for new streaming providers, searchable sources, and catalog-only Feed extensions, including manifest registration, bundling, and verification.
---

# Create a Vega provider

Work from the repository root containing [manifest.json](../../../manifest.json) and [providers/types.ts](../../../providers/types.ts). Keep the extension in this repository. Never preinstall it or its source in Vega mobile or desktop.

## Map one title through the source

1. Identify the requested site or API, provider ID, and intended features. Check existing provider IDs and folders before choosing a stable, unique ID. Ask for the source if it cannot be identified.
2. Inspect representative responses or supplied fixtures. Trace a listing or search result through its detail page, any season request, and the media response for each supported title type. Record which IDs, URLs, pagination fields, and request headers carry between stages. Distinguish a legitimate empty result from an error or login page.
3. Choose modules using the [capability table](../../../docs/provider-capabilities.md). Use [the example](../../../providers/example) for structure only. Its data is synthetic. Preserve unrelated entries and the manifest's existing array or object format.

## Implement the contract

Add `providers/<id>/` and one matching manifest entry. Match `value` exactly, provide a display name, string version and provider type, and advertise only supported features. Omitted capabilities enable catalog, search and playback. See [manifest options](../../../README.md#0-manifestjson) for adult content, version headers and link identity.

Use named exports with the casing below. Import types from `../types`. For example, type the `getPosts` argument as `Parameters<ProviderType["GetHomePosts"]>[0]`. Each entry point is bundled separately, so pass stable links between calls and resolve expiring URLs in `getStream`.

| Feature | Module and handoff |
| --- | --- |
| Catalog | Export `catalog` from `catalog.ts`. Pass each row's `filter` to `getPosts` with `page` and optional `filters`. For a single-file catalog, export the handlers there too. Include reliable IDs for import matching. |
| Listings and search | In `posts.ts`, implement applicable `getPosts` and `getSearchPosts` handlers. Encode `searchQuery`, resolve relative URLs, deduplicate by stable ID or link, and stop at the last page. Both return `Post[]`. |
| Details | In `meta.ts`, consume `Post.link` in `getMeta`. Return `Info` with `movie` or `series`, `imdbId` (empty string if unknown), and `linkList`. Use `directLinks` for movies and already available episodes. |
| Dynamic episodes | For groups requiring another request, omit `directLinks`. Pass `episodesLink` as `url` to `episodes.ts` → `getEpisodes`. Put known season numbers on season groups and known season/episode numbers on individual episodes. Preserve season zero. Never infer numbering from list order. |
| Playback | In `stream.ts`, consume the selected direct or episode link in `getStream`. Return `Stream[]` with server, media URL, format and required media headers. Honor `isDownload` when ordering servers and exclude DRM from downloads. Reject HTML landing pages as media. |

Consult [agent instructions](../../../AGENTS.md) for tracking, settings and sandbox details. Pair `settings.ts` with `hasSettings: true`. Use [preview](../../../docs/hold-to-preview.md) and [DRM](../../../docs/provider-drm.md) guidance when applicable.

Use injected `providerContext` services, common headers and the supplied abort signal. Bound concurrency and request timeouts within the mobile 120-second invocation limit. Avoid Node globals and third-party runtime imports. Return JSON-safe data. Report failures through `throwProviderError` from `../providerErrors`, redacting credentials and signed query strings first.

## Verify the built provider

Replace `myProvider` with the manifest ID. Install dependencies if missing. Both the build and `--rebuild` recreate all of `dist/`, so protect existing work there first.

```sh
npx tsc --noEmit
npm run test:unit
npm run build
node .agents/skills/create-vega-provider/scripts/check-provider.cjs myProvider
```

The [checker](scripts/check-provider.cjs) loads local bundles in Node and checks manifest alignment, stamps and exports without invoking handlers. The default unit suite checks build metadata. For parsing logic, add sanitized fixture tests with injected HTTP responses and run them explicitly with `node --test tests/myProvider.test.cjs`. Include an empty or malformed response. Supply a test `kvStore` if needed.

- For a static catalog array, run `npm test -- myProvider` and inspect the stage results even if the process exits successfully. The runner samples titles and skips search. For catalog-only providers it can return before printing a summary. Check `result.posts` from `await new (require("./tests/test-providers"))().testProvider("myProvider")` in a Node test. For a function-based catalog or a provider without a catalog, call the built handlers directly with a test context.
- Test search separately with `npm run test:provider -- myProvider getSearchPosts --rebuild` when supported. The interactive CLI also accepts `getPosts`, `getMeta`, `getEpisodes` and `getStream`. Reuse actual outputs as inputs. Exercise both movie and series flows where available.
- When live access is available, verify a sample stream with its returned headers and a bounded read. Check playlist contents or media bytes before claiming playback works. Report which stages passed, which used fixtures, and any unverified behavior. Review the diff for unrelated generated changes.
