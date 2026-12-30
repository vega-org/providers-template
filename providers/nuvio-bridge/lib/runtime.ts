import { ProviderContext } from "../../types";
import { NuvioBridgeConfig } from "../config";
import { NuvioRuntimeGlobals } from "../generated/bundledPlugins";
import { isValidHttpUrl } from "./metadata";

export interface LoadedNuvioPlugin {
  id: string;
  name: string;
  source: "bundled" | "manifest" | "url";
  getStreams: (
    tmdbId: string,
    mediaType: "movie" | "tv",
    season: number | null,
    episode: number | null,
  ) => Promise<any>;
}

interface ManifestScraperEntry {
  id?: string;
  name?: string;
  filename?: string;
  file?: string;
  url?: string;
  src?: string;
  path?: string;
  enabled?: boolean;
  disabled?: boolean;
  supportedTypes?: string[];
  types?: string[];
}

const B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Pure-JS Base64 helpers (no Node Buffer dependency — safe in Hermes)
function pureBtoa(input: string): string {
  const str = String(input);
  let output = "";
  let i = 0;
  while (i < str.length) {
    const c1 = str.charCodeAt(i++);
    if (c1 > 255) {
      throw new Error("btoa failed: character outside Latin1 range");
    }
    const c2 = i < str.length ? str.charCodeAt(i++) : NaN;
    const c3 = i < str.length ? str.charCodeAt(i++) : NaN;

    const e1 = c1 >> 2;
    const e2 = ((c1 & 3) << 4) | (Number.isNaN(c2) ? 0 : c2 >> 4);
    const e3 = Number.isNaN(c2)
      ? 64
      : ((c2 & 15) << 2) | (Number.isNaN(c3) ? 0 : c3 >> 6);
    const e4 = Number.isNaN(c3) ? 64 : c3 & 63;

    output +=
      B64_CHARS.charAt(e1) +
      B64_CHARS.charAt(e2) +
      (e3 === 64 ? "=" : B64_CHARS.charAt(e3)) +
      (e4 === 64 ? "=" : B64_CHARS.charAt(e4));
  }
  return output;
}

function pureAtob(input: string): string {
  const str = String(input).replace(/[\s=]+$/g, "").replace(/\s+/g, "");
  let output = "";
  let buffer = 0;
  let bits = 0;

  for (let i = 0; i < str.length; i++) {
    const idx = B64_CHARS.indexOf(str.charAt(i));
    if (idx === -1) {
      throw new Error("atob failed: invalid Base64 character");
    }
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return output;
}

function getSafeGlobal(): any {
  if (typeof globalThis !== "undefined" && globalThis) return globalThis;
  if (typeof global !== "undefined" && global) return global;
  if (typeof self !== "undefined" && self) return self;
  if (typeof window !== "undefined" && window) return window;
  return undefined;
}

function getAtob(): (input: string) => string {
  const g = getSafeGlobal();
  if (g && typeof g.atob === "function") {
    return (input: string) => g.atob(input);
  }
  return pureAtob;
}

function getBtoa(): (input: string) => string {
  const g = getSafeGlobal();
  if (g && typeof g.btoa === "function") {
    return (input: string) => g.btoa(input);
  }
  return pureBtoa;
}

// Pure-JS UTF-8 helpers for lightweight CryptoJS.enc fallback
function utf8Encode(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

function utf8Decode(bytes: number[]): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes[i++];
    if (b1 < 0x80) {
      out += String.fromCharCode(b1);
    } else if (b1 >= 0xc0 && b1 < 0xe0) {
      const b2 = bytes[i++];
      out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
    } else if (b1 >= 0xe0 && b1 < 0xf0) {
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      out += String.fromCharCode(
        ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f),
      );
    } else {
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const b4 = bytes[i++];
      const cp =
        (((b1 & 0x07) << 18) |
          ((b2 & 0x3f) << 12) |
          ((b3 & 0x3f) << 6) |
          (b4 & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function makeWordArray(bytes: number[]) {
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >>> 2] = (words[i >>> 2] || 0) | ((bytes[i] & 0xff) << (24 - (i % 4) * 8));
  }
  return {
    words,
    sigBytes: bytes.length,
    toString(encoder?: { stringify: (wa: any) => string }) {
      return encoder ? encoder.stringify(this) : hexCodec.stringify(this);
    },
  };
}

function wordArrayToBytes(wa: { words: number[]; sigBytes?: number }): number[] {
  const sigBytes =
    typeof wa.sigBytes === "number" ? wa.sigBytes : wa.words.length * 4;
  const bytes: number[] = [];
  for (let i = 0; i < sigBytes; i++) {
    bytes.push((wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff);
  }
  return bytes;
}

const utf8Codec = {
  parse: (str: string) => makeWordArray(utf8Encode(String(str))),
  stringify: (wa: any) => utf8Decode(wordArrayToBytes(wa)),
};

const latin1Codec = {
  parse: (str: string) => {
    const s = String(str);
    const bytes: number[] = [];
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 0xff);
    return makeWordArray(bytes);
  },
  stringify: (wa: any) =>
    wordArrayToBytes(wa)
      .map((b) => String.fromCharCode(b))
      .join(""),
};

const hexCodec = {
  parse: (hexStr: string) => {
    const clean = String(hexStr).replace(/\s+/g, "");
    const bytes: number[] = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.substr(i, 2), 16) || 0);
    }
    return makeWordArray(bytes);
  },
  stringify: (wa: any) =>
    wordArrayToBytes(wa)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
};

const base64Codec = {
  parse: (b64: string) => latin1Codec.parse(getAtob()(String(b64))),
  stringify: (wa: any) => getBtoa()(latin1Codec.stringify(wa)),
};

function resolveCryptoJS(providerContext: ProviderContext): any {
  const g = getSafeGlobal();
  const hostCrypto =
    (providerContext as any)?.CryptoJS ||
    (g ? g.CryptoJS : null) ||
    null;
  if (hostCrypto) return hostCrypto;

  const missingCipher = (name: string) => () => {
    throw new Error(
      `[nuvio-bridge] CryptoJS.${name} is not available in this Vega runtime.`,
    );
  };

  return {
    enc: {
      Utf8: utf8Codec,
      Latin1: latin1Codec,
      Hex: hexCodec,
      Base64: base64Codec,
    },
    AES: {
      encrypt: missingCipher("AES.encrypt"),
      decrypt: missingCipher("AES.decrypt"),
    },
    DES: {
      encrypt: missingCipher("DES.encrypt"),
      decrypt: missingCipher("DES.decrypt"),
    },
    TripleDES: {
      encrypt: missingCipher("TripleDES.encrypt"),
      decrypt: missingCipher("TripleDES.decrypt"),
    },
    MD5: missingCipher("MD5"),
    SHA1: missingCipher("SHA1"),
    SHA256: missingCipher("SHA256"),
    HmacSHA256: missingCipher("HmacSHA256"),
  };
}

function normalizeHeadersInput(input: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;

  if (typeof input.forEach === "function" && typeof input.get === "function") {
    input.forEach((value: string, key: string) => {
      out[key] = String(value);
    });
    return out;
  }

  if (Array.isArray(input)) {
    for (const pair of input) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0])] = String(pair[1]);
      }
    }
    return out;
  }

  if (typeof input === "object") {
    for (const key of Object.keys(input)) {
      const val = input[key];
      if (val !== undefined && val !== null) {
        out[key] = String(val);
      }
    }
  }
  return out;
}

function createHeadersShim(rawHeaders: any) {
  const map = new Map<string, string>();
  const normalized = normalizeHeadersInput(rawHeaders);
  for (const key of Object.keys(normalized)) {
    map.set(key.toLowerCase(), normalized[key]);
  }
  return {
    get: (name: string) => map.get(String(name).toLowerCase()) ?? null,
    has: (name: string) => map.has(String(name).toLowerCase()),
    entries: () => map.entries(),
    keys: () => map.keys(),
    values: () => map.values(),
    forEach: (cb: (val: string, key: string, parent: any) => void) => {
      map.forEach((v, k) => cb(v, k, map));
    },
    raw: () => normalized,
  };
}

export interface FetchDiagnostics {
  ok: number;
  httpErr: number;
  netErr: number;
  lastHttpErr: string;
  lastNetErr: string;
}

export function createFetchDiagnostics(): FetchDiagnostics {
  return {
    ok: 0,
    httpErr: 0,
    netErr: 0,
    lastHttpErr: "",
    lastNetErr: "",
  };
}

function mergeHeadersCaseInsensitive(
  defaults: Record<string, string>,
  overrides: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  const overrideLower = new Set(Object.keys(overrides).map((k) => k.toLowerCase()));
  for (const key of Object.keys(defaults)) {
    if (!overrideLower.has(key.toLowerCase())) {
      result[key] = defaults[key];
    }
  }
  for (const key of Object.keys(overrides)) {
    result[key] = overrides[key];
  }
  return result;
}

function createFetchShim(
  providerContext: ProviderContext,
  timeoutMs: number,
  _fallbackSignal?: AbortSignal,
  stats?: FetchDiagnostics,
) {
  const { axios, commonHeaders } = providerContext;

  return async function fetchShim(url: any, init: any = {}) {
    const requestUrl =
      typeof url === "string" ? url : url && typeof url.url === "string" ? url.url : String(url);
    const method = String(init?.method || "GET").toUpperCase();
    const requestHeaders = mergeHeadersCaseInsensitive(
      normalizeHeadersInput(commonHeaders),
      normalizeHeadersInput(init?.headers),
    );

    const reqConfig: any = {
      url: requestUrl,
      method,
      headers: requestHeaders,
      responseType: "text",
      transformResponse: [(d: any) => d],
      validateStatus: () => true,
      timeout: timeoutMs,
    };
    if (init?.body !== undefined && init?.body !== null) {
      reqConfig.data = init.body;
    }
    if (init?.signal) {
      reqConfig.signal = init.signal;
    }

    let res: any;
    try {
      res =
        typeof axios.request === "function"
          ? await axios.request(reqConfig)
          : typeof axios === "function"
            ? await (axios as any)(reqConfig)
            : method === "GET" || method === "HEAD"
              ? await (axios as any).get(requestUrl, reqConfig)
              : await (axios as any)[method.toLowerCase()](requestUrl, init?.body, reqConfig);
    } catch (err) {
      if (stats) {
        stats.netErr++;
        stats.lastNetErr = `${requestUrl.slice(0, 48)} -> ${err instanceof Error ? err.message : String(err)}`;
      }
      throw err;
    }

    const status = typeof res?.status === "number" ? res.status : res?.data !== undefined ? 200 : 0;
    const ok = status >= 200 && status < 300;
    if (stats) {
      if (ok) stats.ok++;
      else {
        stats.httpErr++;
        stats.lastHttpErr = `${status} ${requestUrl.slice(0, 56)}`;
      }
    }

    const textBody =
      typeof res?.data === "string"
        ? res.data
        : res?.data === undefined || res?.data === null
          ? ""
          : JSON.stringify(res.data);

    let finalUrl = requestUrl;
    try {
      finalUrl = res?.request?.responseURL || res?.config?.url || requestUrl;
    } catch {
      finalUrl = requestUrl;
    }

    return {
      ok,
      status,
      statusText: res?.statusText || "",
      url: finalUrl,
      redirected: finalUrl !== requestUrl,
      headers: createHeadersShim(res?.headers),
      text: async () => textBody,
      json: async () => JSON.parse(textBody),
      arrayBuffer: async () => {
        const bytes = new Uint8Array(textBody.length);
        for (let i = 0; i < textBody.length; i++) {
          bytes[i] = textBody.charCodeAt(i) & 0xff;
        }
        return bytes.buffer;
      },
      clone: () => ({
        ok,
        status,
        statusText: res?.statusText || "",
        url: finalUrl,
        redirected: finalUrl !== requestUrl,
        headers: createHeadersShim(res?.headers),
        text: async () => textBody,
        json: async () => JSON.parse(textBody),
      }),
    };
  };
}

export function createNuvioRuntimeGlobals(
  providerContext: ProviderContext,
  timeoutMs: number,
  signal?: AbortSignal,
  stats?: FetchDiagnostics,
): NuvioRuntimeGlobals {
  const axios = providerContext.axios;
  const cheerio = providerContext.cheerio;
  const CryptoJS = resolveCryptoJS(providerContext);
  const fetch = createFetchShim(providerContext, timeoutMs, signal, stats);
  const atob = getAtob();
  const btoa = getBtoa();
  const moduleObj = { exports: {} as any };

  const requireShim = (specifier: string): any => {
    const id = String(specifier || "").trim();
    if (id === "axios") return axios;
    if (
      id === "cheerio" ||
      id === "cheerio-without-node-native" ||
      id === "cheerio/lib/slim"
    ) {
      return cheerio;
    }
    if (id === "crypto-js" || id === "crypto-js/core") return CryptoJS;
    if (id === "crypto-js/enc-utf8") return CryptoJS.enc?.Utf8;
    if (id === "crypto-js/enc-base64") return CryptoJS.enc?.Base64;
    if (id === "crypto-js/enc-hex") return CryptoJS.enc?.Hex;
    if (id === "crypto-js/enc-latin1") return CryptoJS.enc?.Latin1;
    if (id === "crypto-js/aes") return CryptoJS.AES;
    if (id === "crypto-js/md5") return CryptoJS.MD5;
    if (id === "crypto-js/sha1") return CryptoJS.SHA1;
    if (id === "crypto-js/sha256") return CryptoJS.SHA256;
    if (id === "crypto-js/hmac-sha256") return CryptoJS.HmacSHA256;
    if (id === "url") return { URL, URLSearchParams };

    if (
      id.startsWith("node:") ||
      ["fs", "path", "http", "https", "crypto", "child_process", "os", "net", "tls", "zlib", "stream"].includes(id)
    ) {
      throw new Error(
        `[nuvio-bridge] Node built-in module "${id}" is not supported in Vega/Hermes sandbox.`,
      );
    }

    throw new Error(`[nuvio-bridge] Unsupported require("${id}") in Nuvio plugin.`);
  };

  const safeURL = typeof URL !== "undefined" ? URL : (undefined as any);
  const safeURLSearchParams =
    typeof URLSearchParams !== "undefined" ? URLSearchParams : (undefined as any);

  return {
    require: requireShim,
    module: moduleObj,
    exports: moduleObj.exports,
    fetch,
    axios,
    cheerio,
    CryptoJS,
    atob,
    btoa,
    console,
    setTimeout,
    clearTimeout,
    URL: safeURL,
    URLSearchParams: safeURLSearchParams,
    AbortController: typeof AbortController !== "undefined" ? AbortController : undefined,
    Promise,
  };
}

// Resolve a relative plugin filename against a manifest URL without Node `path`
export function resolveRelativeUrl(baseUrl: string, target: string): string {
  if (isValidHttpUrl(target)) return target.trim();
  const cleanTarget = String(target || "").trim();
  if (!cleanTarget) return "";

  try {
    return new URL(cleanTarget, baseUrl).toString();
  } catch {
    const slashIdx = baseUrl.lastIndexOf("/");
    const baseDir = slashIdx !== -1 ? baseUrl.slice(0, slashIdx + 1) : baseUrl;
    return `${baseDir}${cleanTarget.replace(/^\.?\//, "")}`;
  }
}

export function isPluginAllowed(
  enabledList: string[],
  candidates: Array<string | undefined>,
): boolean {
  if (!enabledList || enabledList.length === 0) return true;
  const allowSet = new Set(enabledList.map((s) => s.trim().toLowerCase()).filter(Boolean));
  if (allowSet.size === 0) return true;
  return candidates.some((c) => c && allowSet.has(c.trim().toLowerCase()));
}

const memoryCache = new Map<string, { value: string; expiresAt: number }>();

export type SettledOutcome<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: any };

export function runAllSettled<T>(promises: Array<Promise<T>>): Promise<SettledOutcome<T>[]> {
  return Promise.all(
    promises.map((p) =>
      Promise.resolve(p).then(
        (value): SettledOutcome<T> => ({ status: "fulfilled", value }),
        (reason): SettledOutcome<T> => ({ status: "rejected", reason }),
      ),
    ),
  );
}

async function fetchTextCached(
  url: string,
  ttlMs: number,
  providerContext: ProviderContext,
  signal?: AbortSignal,
  persistToKv = false,
): Promise<string> {
  const now = Date.now();
  const cacheKey = `nuvio_cache:${url}`;

  const mem = memoryCache.get(cacheKey);
  if (mem && mem.expiresAt > now) {
    return mem.value;
  }

  if (persistToKv && providerContext.kvStore && ttlMs > 0) {
    try {
      const stored = await providerContext.kvStore.get<{ value: string; expiresAt: number }>(
        cacheKey,
      );
      if (stored && typeof stored.value === "string" && stored.expiresAt > now) {
        memoryCache.set(cacheKey, stored);
        return stored.value;
      }
    } catch {
      // ignore cache read failures
    }
  }

  const res = await providerContext.axios.get(url, {
    headers: providerContext.commonHeaders,
    responseType: "text",
    transformResponse: [(d: any) => d],
    signal,
    timeout: 10000,
  });

  const text =
    typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? "");

  if (ttlMs > 0) {
    const entry = { value: text, expiresAt: now + ttlMs };
    memoryCache.set(cacheKey, entry);
    if (persistToKv && providerContext.kvStore) {
      providerContext.kvStore.set(cacheKey, entry).catch(() => {});
    }
  }

  return text;
}

export function extractPluginEntriesFromManifest(
  manifestData: any,
  manifestUrl: string,
): Array<{ id: string; name: string; filename?: string; url: string; supportedTypes?: string[] }> {
  let rawList: ManifestScraperEntry[] = [];
  if (Array.isArray(manifestData)) {
    rawList = manifestData;
  } else if (Array.isArray(manifestData?.scrapers)) {
    rawList = manifestData.scrapers;
  } else if (Array.isArray(manifestData?.providers)) {
    rawList = manifestData.providers;
  } else if (Array.isArray(manifestData?.plugins)) {
    rawList = manifestData.plugins;
  }

  const entries: Array<{
    id: string;
    name: string;
    filename?: string;
    url: string;
    supportedTypes?: string[];
  }> = [];

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    if (item.enabled === false || item.disabled === true) continue;

    const rawPath = item.url || item.filename || item.file || item.src || item.path || "";
    const resolvedUrl = resolveRelativeUrl(manifestUrl, rawPath);
    if (!isValidHttpUrl(resolvedUrl)) continue;

    const fallbackId =
      resolvedUrl.split("/").pop()?.replace(/\.js(\?.*)?$/i, "") || "plugin";
    const id = String(item.id || fallbackId).trim();
    const name = String(item.name || id).trim();
    const types = Array.isArray(item.supportedTypes)
      ? item.supportedTypes.map((t) => String(t).toLowerCase())
      : Array.isArray(item.types)
        ? item.types.map((t) => String(t).toLowerCase())
        : undefined;

    entries.push({
      id,
      name,
      filename: item.filename || item.file,
      url: resolvedUrl,
      supportedTypes: types,
    });
  }

  return entries;
}

function compileDynamicPlugin(
  id: string,
  name: string,
  source: "manifest" | "url",
  code: string,
  env: NuvioRuntimeGlobals,
  errors?: string[],
): LoadedNuvioPlugin | null {
  try {
    // Wrap plugin code in a parameterless inner function so plugins that write
    // `const CryptoJS = require("crypto-js")`, `const cheerio = require("cheerio")`,
    // or `const axios = require("axios")` cleanly shadow the shimmed outer vars
    // instead of throwing "Identifier has already been declared".
    const wrappedBody = [
      "var require = __env.require;",
      "var module = __env.module;",
      "var exports = __env.exports;",
      "var fetch = __env.fetch;",
      "var axios = __env.axios;",
      "var cheerio = __env.cheerio;",
      "var CryptoJS = __env.CryptoJS;",
      "var atob = __env.atob;",
      "var btoa = __env.btoa;",
      "var console = __env.console;",
      "var setTimeout = __env.setTimeout;",
      "var clearTimeout = __env.clearTimeout;",
      "var URL = __env.URL;",
      "var URLSearchParams = __env.URLSearchParams;",
      "var AbortController = __env.AbortController;",
      "var Promise = __env.Promise;",
      "return (function () {",
      code,
      ";if ((!module.exports || typeof module.exports.getStreams !== 'function') && typeof getStreams === 'function') {",
      "  module.exports = Object.assign({}, module.exports, { getStreams: getStreams });",
      "}",
      "return module.exports;",
      "})();",
    ].join("\n");

    const factory = new Function("__env", wrappedBody);
    const exported = factory(env);

    const fn =
      typeof exported?.getStreams === "function"
        ? exported.getStreams
        : typeof exported?.default?.getStreams === "function"
          ? exported.default.getStreams
          : typeof env.module.exports?.getStreams === "function"
            ? env.module.exports.getStreams
            : null;

    if (!fn) {
      const msg = `Plugin "${name}" (${id}) does not export getStreams().`;
      console.warn(`[nuvio-bridge] ${msg}`);
      errors?.push(msg);
      return null;
    }

    return {
      id,
      name,
      source,
      getStreams: fn,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fullMsg = `Failed to load "${name}" (${id}): ${msg}`;
    console.warn(
      `[nuvio-bridge] ${fullMsg}. ` +
        `If running inside Hermes/Vega where dynamic eval or async/await is restricted, ` +
        `drop the plugin .js file into providers/nuvio-bridge/nuvio-plugins/ and run npm run build.`,
    );
    errors?.push(fullMsg);
    return null;
  }
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  shouldStop?: () => boolean,
): Promise<Array<SettledOutcome<R> | null>> {
  const results: Array<SettledOutcome<R> | null> = new Array(items.length).fill(null);
  let nextIndex = 0;
  const width = Math.max(1, Math.min(limit, items.length));

  const runners: Promise<void>[] = [];
  for (let w = 0; w < width; w++) {
    runners.push(
      (async () => {
        while (nextIndex < items.length) {
          if (shouldStop && shouldStop()) break;
          const idx = nextIndex++;
          try {
            const value = await worker(items[idx], idx);
            results[idx] = { status: "fulfilled", value };
          } catch (reason) {
            results[idx] = { status: "rejected", reason };
          }
        }
      })(),
    );
  }

  await Promise.all(runners);
  return results;
}

export async function loadDynamicPlugins(
  cfg: NuvioBridgeConfig,
  mediaType: "movie" | "tv",
  providerContext: ProviderContext,
  signal?: AbortSignal,
  errors?: string[],
  stats?: FetchDiagnostics,
): Promise<LoadedNuvioPlugin[]> {
  if (!cfg.ALLOW_DYNAMIC_EXEC) return [];

  const targets: Array<{
    id: string;
    name: string;
    filename?: string;
    url: string;
    source: "manifest" | "url";
  }> = [];

  if (cfg.NUVIO_MANIFEST_URL && isValidHttpUrl(cfg.NUVIO_MANIFEST_URL)) {
    try {
      const rawManifest = await fetchTextCached(
        cfg.NUVIO_MANIFEST_URL,
        cfg.MANIFEST_CACHE_TTL_MS,
        providerContext,
        signal,
        true,
      );
      const manifestData = JSON.parse(rawManifest);
      const manifestEntries = extractPluginEntriesFromManifest(
        manifestData,
        cfg.NUVIO_MANIFEST_URL,
      );

      for (const entry of manifestEntries) {
        if (
          entry.supportedTypes &&
          entry.supportedTypes.length > 0 &&
          !entry.supportedTypes.includes(mediaType) &&
          !(mediaType === "tv" && entry.supportedTypes.includes("series"))
        ) {
          continue;
        }
        if (
          !isPluginAllowed(cfg.ENABLED_PLUGINS, [
            entry.id,
            entry.name,
            entry.filename,
            entry.url,
          ])
        ) {
          continue;
        }
        targets.push({
          id: entry.id,
          name: entry.name,
          filename: entry.filename,
          url: entry.url,
          source: "manifest",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fullMsg = `Manifest fetch failed (${cfg.NUVIO_MANIFEST_URL}): ${msg}`;
      console.warn(`[nuvio-bridge] ${fullMsg}`);
      errors?.push(fullMsg);
    }
  }

  for (const url of cfg.NUVIO_PLUGIN_URLS) {
    if (!isValidHttpUrl(url)) continue;
    const filename = url.split("/").pop() || "";
    const id = filename.replace(/\.js(\?.*)?$/i, "") || url;
    if (!isPluginAllowed(cfg.ENABLED_PLUGINS, [id, filename, url])) continue;
    if (targets.some((t) => t.url === url)) continue;
    targets.push({ id, name: id, filename, url, source: "url" });
  }

  if (targets.length === 0) return [];

  // Limit concurrent downloads so Android OkHttp isn't starved on large manifests
  const perFetchTimeout =
    targets.length > 10 ? Math.min(cfg.PLUGIN_TIMEOUT_MS, 8000) : cfg.PLUGIN_TIMEOUT_MS;
  const fetched = await runWithConcurrency(targets, 4, async (target) => {
    // Keep remote JS blobs in memory only to avoid flooding Android AsyncStorage
    const code = await fetchTextCached(
      target.url,
      cfg.MANIFEST_CACHE_TTL_MS,
      providerContext,
      signal,
      false,
    );
    const env = createNuvioRuntimeGlobals(
      providerContext,
      perFetchTimeout,
      signal,
      stats,
    );
    return compileDynamicPlugin(target.id, target.name, target.source, code, env, errors);
  });

  const loaded: LoadedNuvioPlugin[] = [];
  for (const res of fetched) {
    if (!res) continue;
    if (res.status === "fulfilled" && res.value) {
      loaded.push(res.value);
    } else if (res.status === "rejected") {
      const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
      errors?.push(msg);
    }
  }
  return loaded;
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Plugin "${label}" timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    promise.then(
      (value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      },
    );
  });
}
