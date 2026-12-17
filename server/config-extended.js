export function readExtendedConfig({ readStr, readOptionalStr, readInt, readBool, readEnum, readCsvList }, env) {
  return {
    webhooks: {
      retryMax: readInt(env, 'CLIPSMITH_WEBHOOK_RETRY_MAX', 5, { min: 1, max: 20 }),
      backoffBaseMs: readInt(env, 'CLIPSMITH_WEBHOOK_BACKOFF_BASE_MS', 15_000, { min: 500, max: 600_000 }),
    },
    watch: {
      intervalMs: readInt(env, 'CLIPSMITH_WATCH_INTERVAL_MS', 900_000, { min: 10_000, max: 86_400_000 }),
      backlog: readEnum(env, 'CLIPSMITH_WATCH_BACKLOG', new Set(['all', 'latest', 'none']), 'latest'),
    },
    hyperframes: {
      enabled: readBool(env, 'CLIPSMITH_HYPERFRAMES', false),
      packagePath: readOptionalStr(env, 'CLIPSMITH_HYPERFRAMES_PATH'),
      chromePath: readOptionalStr(env, 'CLIPSMITH_HYPERFRAMES_CHROME'),
      cacheDir: readOptionalStr(env, 'CLIPSMITH_HYPERFRAMES_CACHE'),
      defaultBlocks: readCsvList(env, 'CLIPSMITH_HYPERFRAMES_DEFAULTS'),
    },
    dubbing: {
      enabled: readBool(env, 'CLIPSMITH_DUBBING', false),
      ttsEngine: readEnum(env, 'CLIPSMITH_TTS_ENGINE', new Set(['piper', 'coqui', 'melo', 'os']), 'piper'),
      piperVoicesDir: readOptionalStr(env, 'CLIPSMITH_PIPER_VOICES'),
      translationBackend: readEnum(env, 'CLIPSMITH_TRANSLATE_BACKEND', new Set(['hermes', 'marianmt']), 'hermes'),
      glossaryPath: readOptionalStr(env, 'CLIPSMITH_GLOSSARY_PATH'),
      targetLanguages: readCsvList(env, 'CLIPSMITH_DUB_LANGS'),
    },
    cloud: {
      burstEnabled: readBool(env, 'CLIPSMITH_CLOUD_BURST_ENABLED', false),
      provider: readEnum(env, 'CLIPSMITH_CLOUD_PROVIDER', new Set(['runpod', 'vast']), 'runpod'),
      apiKey: readOptionalStr(env, 'CLIPSMITH_CLOUD_API_KEY'),
    },
    pluginRegistry: {
      indexUrl: readStr(env, 'CLIPSMITH_PLUGIN_REGISTRY_URL', 'https://plugins.clipsmith.dev/index.json'),
      publicKeyPem: readOptionalStr(env, 'CLIPSMITH_PLUGIN_PUBLIC_KEY'),
    },
  };
}
