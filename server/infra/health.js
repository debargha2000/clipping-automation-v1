import fs from 'node:fs';
import { getConfig } from '../config.js';
import { getDb, getHealthCounts } from '../db.js';
import { getCachedHermesProbe, probeHermesCli } from '../hermes.js';
import { getDataDirs, resolveBinaries } from '../paths.js';
import { probeWhisperRuntime } from '../pipeline/media.js';
import { getSystemResourcesOverview } from '../pipeline/resources.js';
import { runProcess } from './process.js';

async function getAvailableEncoders(ffmpeg) {
  if (!ffmpeg) return [];
  try {
    const res = await runProcess(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 4000 });
    return res.stdout
      .split(/\r?\n/)
      .map(line => line.match(/^\s*[VAS]\S*\s+(\S+)/)?.[1])
      .filter(e => e && (e.startsWith('h264') || e.startsWith('hevc') || e === 'libx264' || e === 'libx265'));
  } catch {
    return [];
  }
}

function checkDataDirFreeBytes(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stat = fs.statfsSync(dir);
  return Number(stat.bavail) * Number(stat.bsize);
}

/**
 * Comprehensive health check across DB, filesystem, Hermes, FFmpeg, Whisper, and Social Vault.
 */
export async function runHealthChecks({ db = null } = {}) {
  const cfg = getConfig();
  const bins = resolveBinaries();
  const checks = {};

  const dbStart = Date.now();
  let counts = { jobs: 0, clips: 0, feedback: 0 };
  try {
    const activeDb = db || getDb();
    activeDb.prepare('SELECT 1').get();
    counts = getHealthCounts(activeDb);
    checks.db = { ok: true, latencyMs: Date.now() - dbStart };
  } catch (err) {
    checks.db = { ok: false, latencyMs: Date.now() - dbStart, error: err?.message || String(err) };
  }

  try {
    const { dataDir } = getDataDirs();
    checks.fs = { ok: true, freeBytes: checkDataDirFreeBytes(dataDir), dataDir };
  } catch (err) {
    checks.fs = { ok: false, freeBytes: 0, dataDir: '', error: err?.message || String(err) };
  }

  const hermesStart = Date.now();
  let hermesProbe = getCachedHermesProbe();
  if (!hermesProbe) hermesProbe = await probeHermesCli({ wait: false }).catch(err => ({ ok: false, error: err?.message }));
  checks.hermes = {
    ok: Boolean(hermesProbe?.available || hermesProbe?.model),
    latencyMs: Date.now() - hermesStart,
    version: hermesProbe?.version || null,
    model: hermesProbe?.model || null,
    ...(hermesProbe?.error ? { error: hermesProbe.error } : {}),
  };

  const ffmpegStart = Date.now();
  const [whisper, encoders, resources] = await Promise.all([
    probeWhisperRuntime().catch(err => ({ available: false, cuda: false, model: cfg.whisper.model, error: err?.message })),
    getAvailableEncoders(bins.ffmpeg),
    getSystemResourcesOverview({ whisperCuda: false }).catch(() => null),
  ]);
  checks.ffmpeg = {
    ok: Boolean(bins.ffmpeg && bins.ffprobe),
    latencyMs: Date.now() - ffmpegStart,
    encoders,
    ...(bins.ffmpeg && bins.ffprobe ? {} : { error: 'ffmpeg/ffprobe not found on PATH' }),
  };

  checks.whisper = {
    ok: Boolean(whisper?.available),
    model: whisper?.model || cfg.whisper.model,
    cuda: Boolean(whisper?.cuda),
    ...(whisper?.error ? { error: whisper.error } : {}),
  };

  const keySource = cfg.social.keyFile ? 'file' : (cfg.social.masterKey ? 'env' : 'auto');
  checks.socialVault = { ok: true, keySource };

  const coreOk = Boolean(checks.db.ok && checks.fs.ok);
  const allOk = Boolean(coreOk && checks.ffmpeg.ok && checks.whisper.ok);
  const status = allOk ? 'healthy' : (coreOk ? 'degraded' : 'unhealthy');

  return {
    status,
    timestamp: new Date().toISOString(),
    checks,
    ok: coreOk,
    storage: 'sqlite',
    binaries: {
      ffmpeg: Boolean(bins.ffmpeg),
      ffprobe: Boolean(bins.ffprobe),
      ytdlp: Boolean(bins.ytdlp),
      python: Boolean(bins.python),
      hermes: Boolean(bins.hermes),
    },
    hermes: hermesProbe,
    whisper,
    resources: whisper?.cuda
      ? await getSystemResourcesOverview({ whisperCuda: true }).catch(() => resources)
      : resources,
    counts,
  };
}
