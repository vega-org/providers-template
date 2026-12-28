# Provider feedback and caching in Vega Mobile

## Update a countdown in place

Use the optional `providerContext.toast` inside an active provider call. Await `show` once and keep the returned numeric ID. Each successful update changes the text in the existing toast and resets its expiry. The app adds the provider name.

```ts
const toast = providerContext.toast;
const id = await toast?.show("Ready in 5s", 2500);
let visible = id !== undefined;
try {
  for (let seconds = 5; seconds > 0; seconds--) {
    if (signal?.aborted) return [];
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (signal?.aborted) return [];
    if (toast && id !== undefined && visible && seconds > 1) {
      visible = await toast.update(id, `Ready in ${seconds - 1}s`, 2500);
    }
  }
} finally {
  if (toast && id !== undefined && visible) await toast.dismiss(id);
}
```

- `show(message, durationMs?)` returns a promise for a numeric ID.
- `update(id, message, durationMs?)` and `dismiss(id)` resolve to a boolean. A false result means the toast expired, was replaced, or belongs to a different provider or source. Stop sending updates for that ID.
- Use 1–240 characters. Duration defaults to 3 seconds and is limited to 1–10 seconds per call. Messages expire automatically if the provider exits or is cancelled.
- Older app builds may omit `toast`. Avoid displaying sensitive information, and keep timer work within the provider call's normal timeout.

## Opt out of response caching

Set `"disableCache": true` on an individual provider in the source manifest or local bundle. Increment its version when distributing an update. The flag applies to the installed version. Omit the flag or set it to false for normal caching.

Vega Mobile skips persistent reads and writes for provider catalogs, Home rows, Feed snapshots, hero details, title info, and episode lists. It skips next-episode stream prefetch and requests fresh HTTP responses. Active views can display their current data and share requests. Inactive queries are discarded as soon as the last observer leaves. Previously stored records are ignored while the flag is enabled.

This setting preserves installed code, settings, provider-owned state and KV storage, cookies, downloads, watch progress, and history. It does not control external image caches, media buffers, or independent metadata services.
