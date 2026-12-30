import { ProviderContext, SettingsField } from "../types";
import { defaultConfig } from "./config";

export const getSettingsSchema = async function ({
  providerContext: _providerContext,
}: {
  providerContext: ProviderContext;
}): Promise<SettingsField[]> {
  return [
    {
      key: "NUVIO_MANIFEST_URL",
      type: "text",
      label: "Nuvio Manifest URL",
      description: "URL to a Nuvio plugin repository manifest.json",
      placeholder: "https://raw.githubusercontent.com/user/repo/main/manifest.json",
      defaultValue: defaultConfig.NUVIO_MANIFEST_URL,
    },
    {
      key: "NUVIO_PLUGIN_URLS",
      type: "text",
      label: "Direct Nuvio Plugin URLs",
      description: "Optional comma-separated list of direct Nuvio .js plugin URLs",
      placeholder: "https://example.com/plugin1.js, https://example.com/plugin2.js",
      defaultValue: defaultConfig.NUVIO_PLUGIN_URLS.join(", "),
    },
    {
      key: "ENABLED_PLUGINS",
      type: "text",
      label: "Enabled Plugins Filter",
      description: "Optional comma-separated plugin IDs/names to run (empty = all)",
      placeholder: "plugin-one, plugin-two",
      defaultValue: defaultConfig.ENABLED_PLUGINS.join(", "),
    },
    {
      key: "PLUGIN_TIMEOUT_MS",
      type: "number",
      label: "Plugin Timeout (ms)",
      description: "Maximum wait time per Nuvio plugin",
      defaultValue: defaultConfig.PLUGIN_TIMEOUT_MS,
      min: 2000,
      max: 60000,
    },
    {
      key: "INCLUDE_BUNDLED_PLUGINS",
      type: "toggle",
      label: "Run Bundled Local Plugins",
      description: "Execute Hermes-safe plugins bundled at build time",
      defaultValue: defaultConfig.INCLUDE_BUNDLED_PLUGINS,
    },
    {
      key: "ALLOW_DYNAMIC_EXEC",
      type: "toggle",
      label: "Allow Dynamic Remote Plugins",
      description: "Load remote manifest/URL plugins at runtime (disable if Hermes rejects them)",
      defaultValue: defaultConfig.ALLOW_DYNAMIC_EXEC,
    },
    {
      key: "LOAD_ALL_SERVERS",
      type: "toggle",
      label: "Load All Servers Before Playing",
      description: "Wait for all plugins to finish (slower start, more servers on first open)",
      defaultValue: defaultConfig.LOAD_ALL_SERVERS,
    },
    {
      key: "TMDB_API_KEY",
      type: "text",
      label: "TMDB API Key (Optional)",
      description: "Optional fallback key; leave empty to use keyless Cinemeta lookup",
      placeholder: "",
      defaultValue: defaultConfig.TMDB_API_KEY,
    },
  ];
};
