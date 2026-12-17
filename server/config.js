import './paths.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { VALID_REASONINGS } from './db/constants.js';
import { readExtendedConfig } from './config-extended.js';
import { readSocialConfig } from './social/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const VALID_RESOURCE_MODES = new Set(['auto', 'max', 'balanced', 'eco']);
const DEFAULT_MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;

function readStr(env, key, fallback = '') {
  const val = env[key];
  if (val === undefined || val === null) return fallback;
  const trimmed = String(val).trim();
  return trimmed || fallback;
}

function readOptionalStr(env, key) {
  const val = env[key];
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed || null;
}

function readInt(env, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.trunc(parsed);
  if (clamped < min || clamped > max) return fallback;
  return clamped;
}

function readFloat(env, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function readBool(env, key, fallback = false) {
  const raw = String(env[key] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === '1' || raw === 'true' || raw === 'yes') return true;
  if (raw === '0' || raw === 'false' || raw === 'no') return false;
  return fallback;
}

function readEnum(env, key, validSet, fallback) {
  const val = readStr(env, key, fallback).toLowerCase();
  return validSet.has(val) ? val : fallback;
}

function readCsvList(env, key) {
  const raw = readOptionalStr(env, key);
  if (!raw) return [];
  return raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

function readApiTokens(env) {
  const list = [];
  const primary = readStr(env, 'CLIPSMITH_TOKEN', '');
  if (primary) list.push({ token: primary, scopes: ['*'] });
  const extraRaw = readOptionalStr(env, 'CLIPSMITH_TOKENS');
  if (extraRaw) {
    for (const part of extraRaw.split(/[;\n]+/).flatMap(s => s.split(','))) {
      const item = part.trim();
      if (!item) continue;
      const sep = item.indexOf(':');
      const token = (sep > 0 ? item.slice(0, sep) : item).trim();
      const scopes = sep > 0
        ? item.slice(sep + 1).split('|').map(s => s.trim().toLowerCase()).filter(Boolean)
        : ['*'];
      if (token) list.push({ token, scopes: scopes.length > 0 ? scopes : ['*'] });
    }
  }
  return list;
}

/**
 * Reads and validates runtime configuration from environment variables.
 * Evaluates dynamically against `env` so test suites can override process.env safely.
 */
export function getConfig(env = process.env) {
  const dataDir = path.resolve(readStr(env, 'CLIPSMITH_DATA_DIR', path.join(DEFAULT_ROOT, 'data')));
  return {
    server: {
      port: readInt(env, 'PORT', 3001, { min: 1, max: 65535 }),
      host: readStr(env, 'HOST', '127.0.0.1'),
      multiUser: readBool(env, 'CLIPSMITH_MULTI_USER', false),
      pluginDir: readOptionalStr(env, 'CLIPSMITH_PLUGIN_DIR'),
      token: readStr(env, 'CLIPSMITH_TOKEN', ''),
      tokens: readApiTokens(env),
      authReadRoutes: readBool(env, 'CLIPSMITH_AUTH_READ_ROUTES', false),
      allowedOrigins: readCsvList(env, 'CLIPSMITH_ALLOWED_ORIGINS'),
      rateLimitRpm: readInt(env, 'CLIPSMITH_RATE_LIMIT_RPM', 240, { min: 0, max: 10_000 }),
      maxUploadBytes: readInt(env, 'CLIPSMITH_MAX_UPLOAD_BYTES', DEFAULT_MAX_UPLOAD_BYTES, { min: 1 }),
      maxDataBytes: readInt(env, 'CLIPSMITH_MAX_DATA_BYTES', 0, { min: 0 }),
      allowPrivateUrls: readBool(env, 'CLIPSMITH_ALLOW_PRIVATE_URLS', false),
      archiveRetentionDays: readInt(env, 'CLIPSMITH_ARCHIVE_RETENTION_DAYS', 14, { min: 0 }),
      tempRetentionHours: readInt(env, 'CLIPSMITH_TEMP_RETENTION_HOURS', 24, { min: 0 }),
      dataDir,
    },
    whisper: {
      model: readStr(env, 'WHISPER_MODEL', 'base'),
      beamSize: readInt(env, 'WHISPER_BEAM_SIZE', 1, { min: 1, max: 10 }),
      workers: readInt(env, 'WHISPER_WORKERS', 0, { min: 0, max: 8 }),
      maxVramMb: readInt(env, 'WHISPER_MAX_VRAM_MB', 0, { min: 0, max: 65536 }),
      diarize: readBool(env, 'CLIPSMITH_DIARIZE', true),
      timeoutMs: readInt(env, 'WHISPER_TIMEOUT_MS', 0, { min: 0 }),
      idleTimeoutMs: readInt(env, 'WHISPER_IDLE_TIMEOUT_MS', 0, { min: 0 }),
    },
    hermes: {
      model: readOptionalStr(env, 'HERMES_MODEL'),
      provider: readOptionalStr(env, 'HERMES_PROVIDER'),
      reasoning: readEnum(env, 'HERMES_REASONING', VALID_REASONINGS, 'medium'),
      mode: readStr(env, 'HERMES_MODE', 'cli').toLowerCase(),
      vision: readBool(env, 'HERMES_VISION', false),
      runBudget: readInt(env, 'HERMES_RUN_BUDGET', 0, { min: 0 }),
      timeoutMs: readInt(env, 'HERMES_TIMEOUT_MS', 0, { min: 0 }),
      concurrency: readInt(env, 'HERMES_CONCURRENCY', 4, { min: 1, max: 12 }),
    },
    media: {
      ffmpegIdleTimeoutMs: readInt(env, 'FFMPEG_IDLE_TIMEOUT_MS', 120_000, { min: 0 }),
      ytdlpIdleTimeoutMs: readInt(env, 'YTDLP_IDLE_TIMEOUT_MS', 120_000, { min: 0 }),
      ytdlpMaxFilesizeMb: readInt(env, 'YTDLP_MAX_FILESIZE_MB', 0, { min: 0 }),
      ytdlpMaxHeight: readInt(env, 'YTDLP_MAX_HEIGHT', 1080, { min: 360, max: 2160 }),
      encoder: readStr(env, 'CLIPSMITH_ENCODER', 'auto').toLowerCase(),
      resourceMode: readEnum(env, 'CLIPSMITH_RESOURCE_MODE', VALID_RESOURCE_MODES, 'auto'),
      renderTimeoutMs: readInt(env, 'RENDER_TIMEOUT_MS', 0, { min: 0 }),
      renderQaSilenceStrict: readBool(env, 'CLIPSMITH_RENDER_QA_SILENCE_STRICT', true),
      phashDedupe: readBool(env, 'CLIPSMITH_PHASH_DEDUPE', false),
      renderConcurrency: readInt(env, 'RENDER_CONCURRENCY', 0, { min: 0, max: 12 }),
      framingConcurrency: readInt(env, 'FRAMING_CONCURRENCY', 0, { min: 0, max: 16 }),
      jobConcurrency: readInt(env, 'JOB_CONCURRENCY', 0, { min: 0, max: 4 }),
      parallelIngestWhisper: readBool(env, 'INGEST_PARALLEL_WHISPER', false),
      speakerAwareCrop: {
        enabled: readBool(env, 'CLIPSMITH_SPEAKER_AWARE_CROP', true),
        faceDetector: readEnum(env, 'CLIPSMITH_FACE_DETECTOR', new Set(['yunet', 'mediapipe']), 'yunet'),
        talknetModel: readOptionalStr(env, 'CLIPSMITH_TALKNET_MODEL'),
        minSpeakerDurationSec: readFloat(env, 'CLIPSMITH_MIN_SPEAKER_DUR', 1.5, { min: 0.5, max: 30 }),
        cropSmoothingSec: readFloat(env, 'CLIPSMITH_CROP_SMOOTHING', 0.45, { min: 0.1, max: 5 }),
      },
      webcamDetection: {
        enabled: readBool(env, 'CLIPSMITH_WEBCAM_DETECT', true),
        minConsistencyFrames: readInt(env, 'CLIPSMITH_WEBCAM_CONSISTENCY', 15, { min: 5, max: 300 }),
        cornerThreshold: readFloat(env, 'CLIPSMITH_WEBCAM_CORNER_THRESH', 0.15, { min: 0.05, max: 0.3 }),
      },
    },
    studio: {
      piperBin: readOptionalStr(env, 'PIPER_BIN'),
      nvidiaApiKey: readOptionalStr(env, 'NVIDIA_API_KEY'),
    },
    ...readExtendedConfig({ readStr, readOptionalStr, readInt, readBool, readEnum, readCsvList }, env),
    social: readSocialConfig(env),
  };
}
