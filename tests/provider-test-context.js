const axios = require("axios");
const cheerio = require("cheerio");
const fs = require("fs");
const path = require("path");

const rootDir = path.join(__dirname, "..");
const urlsEndpoint =
  "https://raw.githubusercontent.com/Zenda-Cross/vega-providers/refs/heads/main/urls.json";
const nativeFetch = global.fetch;

global.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (url === urlsEndpoint) {
    const providerUrls = fs.readFileSync(
      path.join(rootDir, "urls.json"),
      "utf-8",
    );
    return new Response(providerUrls, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return nativeFetch(input, init);
};

const { openWebView } = require("./open-web-view");

// Mirror the single visible notice for local provider tests.
let nextToast = 0;
let currentToast;
const toast = {
  async show(message, durationMs = 3000) {
    const id = ++nextToast;
    currentToast = {id, message, until: Date.now() + Math.max(1000, Math.min(10000, durationMs))};
    console.log("[toast]", message);
    return id;
  },
  async update(id, message, durationMs = 3000) {
    if (!currentToast || currentToast.id !== id || currentToast.until <= Date.now()) return false;
    currentToast.message = message;
    currentToast.until = Date.now() + Math.max(1000, Math.min(10000, durationMs));
    console.log("[toast update]", message);
    return true;
  },
  async dismiss(id) {
    if (!currentToast || currentToast.id !== id || currentToast.until <= Date.now()) return false;
    currentToast = undefined;
    return true;
  },
};

const providerContext = {
  toast,
  openWebView,
  axios,
  cheerio,
  commonHeaders: {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  },
  Aes: {},
};

module.exports = { providerContext };
