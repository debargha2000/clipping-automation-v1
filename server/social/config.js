function readStr(env, key, fallback = '') {
  const val = env[key];
  if (val === undefined || val === null) return fallback;
  return String(val).trim() || fallback;
}

function readOptionalStr(env, key) {
  const val = env[key];
  if (val === undefined || val === null) return null;
  const t = String(val).trim();
  return t || null;
}

function readBool(env, key, fallback = false) {
  const raw = String(env[key] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  if (raw === '0' || raw === 'false' || raw === 'no') return false;
  return fallback;
}

function readInt(env, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

/** Reads social publishing, OAuth, S3 staging, and rate-governor config from env. */
export function readSocialConfig(env = process.env) {
  const metaGraphVersion = readStr(env, 'META_GRAPH_VERSION', 'v26.0');
  return {
    enabled: readBool(env, 'CLIPSMITH_SOCIAL_ENABLED', false),
    masterKey: readOptionalStr(env, 'CLIPSMITH_SOCIAL_KEY'),
    keyFile: readOptionalStr(env, 'CLIPSMITH_SOCIAL_KEY_FILE'),
    privacyLock: readBool(env, 'CLIPSMITH_SOCIAL_PRIVACY_LOCK', true),
    tickMs: readInt(env, 'CLIPSMITH_SOCIAL_TICK_MS', 15_000, { min: 500, max: 300_000 }),
    publicOrigin: readStr(env, 'CLIPSMITH_PUBLIC_ORIGIN', 'http://127.0.0.1:5173'),
    apiOrigin: readStr(env, 'CLIPSMITH_API_ORIGIN', 'http://127.0.0.1:3001'),
    s3TtlHours: readInt(env, 'CLIPSMITH_SOCIAL_S3_TTL_HOURS', 12, { min: 1, max: 168 }),
    youtube: {
      clientId: readOptionalStr(env, 'YOUTUBE_CLIENT_ID'),
      clientSecret: readOptionalStr(env, 'YOUTUBE_CLIENT_SECRET'),
      apiBase: readStr(env, 'YOUTUBE_API_BASE', 'https://www.googleapis.com'),
      oauthBase: readStr(env, 'YOUTUBE_OAUTH_BASE', 'https://accounts.google.com'),
      tokenUrl: readStr(env, 'YOUTUBE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
      dailyUploadCap: readInt(env, 'YOUTUBE_DAILY_UPLOAD_CAP', 90, { min: 1, max: 100 }),
      dailyUnitCap: readInt(env, 'YOUTUBE_DAILY_UNIT_CAP', 9000, { min: 100, max: 10000 }),
    },
    meta: {
      appId: readOptionalStr(env, 'META_APP_ID'),
      appSecret: readOptionalStr(env, 'META_APP_SECRET'),
      graphVersion: metaGraphVersion,
      graphBase: readStr(env, 'META_GRAPH_BASE', `https://graph.facebook.com/${metaGraphVersion}`),
      igGraphBase: readStr(env, 'META_IG_GRAPH_BASE', `https://graph.instagram.com/${metaGraphVersion}`),
      ruploadBase: readStr(env, 'META_RUPLOAD_BASE', 'https://rupload.facebook.com'),
      igDailyCap: readInt(env, 'IG_DAILY_POST_CAP', 40, { min: 1, max: 100 }),
      igContainerCap: readInt(env, 'IG_DAILY_CONTAINER_CAP', 300, { min: 1, max: 400 }),
      fbDailyCap: readInt(env, 'FB_DAILY_REEL_CAP', 25, { min: 1, max: 30 }),
    },
    tiktok: {
      clientKey: readOptionalStr(env, 'TIKTOK_CLIENT_KEY'),
      clientSecret: readOptionalStr(env, 'TIKTOK_CLIENT_SECRET'),
      apiBase: readStr(env, 'TIKTOK_API_BASE', 'https://open.tiktokapis.com'),
      authBase: readStr(env, 'TIKTOK_AUTH_BASE', 'https://www.tiktok.com'),
      dailyPostCap: readInt(env, 'TIKTOK_DAILY_POST_CAP', 12, { min: 1, max: 20 }),
      rpmCap: readInt(env, 'TIKTOK_RPM_CAP', 5, { min: 1, max: 6 }),
      transferMode: readStr(env, 'TIKTOK_TRANSFER_MODE', 'FILE_UPLOAD').toUpperCase(),
    },
    linkedin: {
      clientId: readOptionalStr(env, 'LINKEDIN_CLIENT_ID'),
      clientSecret: readOptionalStr(env, 'LINKEDIN_CLIENT_SECRET'),
      apiBase: readStr(env, 'LINKEDIN_API_BASE', 'https://api.linkedin.com'),
      dailyPostCap: readInt(env, 'LINKEDIN_DAILY_POST_CAP', 25, { min: 1, max: 100 }),
    },
    threads: {
      appId: readOptionalStr(env, 'THREADS_APP_ID') || readOptionalStr(env, 'META_APP_ID'),
      appSecret: readOptionalStr(env, 'THREADS_APP_SECRET') || readOptionalStr(env, 'META_APP_SECRET'),
      apiBase: readStr(env, 'THREADS_API_BASE', 'https://graph.threads.net/v1.0'),
      dailyPostCap: readInt(env, 'THREADS_DAILY_POST_CAP', 40, { min: 1, max: 250 }),
    },
    bluesky: {
      pdsBase: readStr(env, 'BLUESKY_PDS_BASE', 'https://bsky.social'),
      dailyPostCap: readInt(env, 'BLUESKY_DAILY_POST_CAP', 30, { min: 1, max: 150 }),
    },
    x: {
      clientId: readOptionalStr(env, 'X_CLIENT_ID'),
      clientSecret: readOptionalStr(env, 'X_CLIENT_SECRET'),
      apiBase: readStr(env, 'X_API_BASE', 'https://api.twitter.com'),
      uploadBase: readStr(env, 'X_UPLOAD_BASE', 'https://upload.twitter.com'),
      dailyPostCap: readInt(env, 'X_DAILY_POST_CAP', 50, { min: 1, max: 300 }),
    },
    s3: {
      endpoint: readOptionalStr(env, 'CLIPSMITH_S3_ENDPOINT'),
      region: readStr(env, 'CLIPSMITH_S3_REGION', 'auto'),
      bucket: readOptionalStr(env, 'CLIPSMITH_S3_BUCKET'),
      accessKeyId: readOptionalStr(env, 'CLIPSMITH_S3_ACCESS_KEY_ID'),
      secretAccessKey: readOptionalStr(env, 'CLIPSMITH_S3_SECRET_ACCESS_KEY'),
      publicBaseUrl: readOptionalStr(env, 'CLIPSMITH_S3_PUBLIC_BASE_URL'),
    },
  };
}
