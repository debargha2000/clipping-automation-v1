import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { getClipById, getJobBundle } from '../db/repositories.js';
import { canonicalizeStreamUrl } from '../infra/fs-cache.js';
import { isPathInside } from '../infra/fs-ops.js';
import { isJobActive } from '../pipeline/queue.js';
import {
  STAGE_KEYS,
  UUID_RE,
  VALID_DISCOVERY_MODES,
  VALID_PRESETS,
  VALID_REASONINGS,
  VALID_REFRAMES,
  VALID_RENDER_POLICIES,
  VALID_SOURCE_QUALITIES,
  VALID_SUBTITLE_STYLES,
} from './constants.js';
import { BadRequestError, ConflictError, NotFoundError } from './errors.js';

export function requireUuid(id, message = 'A valid id is required') {
  if (!id || !UUID_RE.test(String(id))) throw new BadRequestError(message);
  return String(id);
}

export function requireJobBundle(db, jobId, opts) {
  const bundle = getJobBundle(db, jobId, opts);
  if (!bundle) throw new NotFoundError('Job not found');
  return bundle;
}

export function requireClip(db, clipId) {
  const clip = getClipById(db, requireUuid(clipId, 'Invalid clip id'));
  if (!clip) throw new NotFoundError('Clip not found');
  return clip;
}

export function assertJobIdle(job, message = 'Wait for the active/paused job pipeline to finish (or cancel it) first.') {
  const jobId = typeof job === 'string' ? job : job?.id;
  const status = typeof job === 'string' ? null : job?.status;
  if (isJobActive(jobId) || status === 'paused') {
    throw new ConflictError(message);
  }
}

export function assertSourcePresent(bundle, message = 'Original source video missing; cannot proceed.') {
  if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
    throw new BadRequestError(message);
  }
  return bundle.job.source_path;
}

export function parseStageKey(stage) {
  if (stage !== undefined && stage !== null && stage !== '' && !STAGE_KEYS.includes(stage)) {
    throw new BadRequestError(`Invalid stage "${stage}".`);
  }
  return stage || null;
}

export function parseCreateJobInput(body, dirs) {
  const sourceType = body.source_type === 'file' ? 'file' : 'url';
  const streamUrl = String(body.stream_url || '').trim();
  let sourcePath = body.source_path ? String(body.source_path).trim() : null;

  if (sourceType === 'url') {
    if (!streamUrl) throw new BadRequestError('stream_url is required');
    let parsed;
    try { parsed = new URL(streamUrl); } catch {
      throw new BadRequestError('stream_url must be a valid http(s) URL');
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestError(`Unsupported URL scheme "${parsed.protocol}". Only http/https links or local files are allowed.`);
    }
    if (body.authorized !== true) {
      throw new BadRequestError('Please confirm you own or have permission to process this stream link.');
    }
  } else {
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new BadRequestError('A valid uploaded or local video file is required.');
    }
    const resolvedSource = path.resolve(sourcePath);
    if (!isPathInside(resolvedSource, dirs.uploadsDir, dirs.jobsDir)) {
      throw new BadRequestError('source_path must be a file previously uploaded to ClipSmith (data/uploads).');
    }
    sourcePath = resolvedSource;
  }

  const preset = body.preset || 'gaming';
  const reframeMode = body.reframe_mode || 'blur_fit';
  const discoveryMode = body.discovery_mode || 'fixed';
  const renderPolicy = body.render_policy || 'top_n';
  const hermesReasoning = String(body.hermes_reasoning || getConfig().hermes.reasoning).trim().toLowerCase();
  const hermesModelRaw = body.hermes_model ? String(body.hermes_model).trim() : null;
  if (hermesModelRaw && (!/^[a-zA-Z0-9._:/~-]{1,120}$/.test(hermesModelRaw) || hermesModelRaw.startsWith('-'))) {
    throw new BadRequestError(`Invalid hermes_model "${hermesModelRaw}".`);
  }
  const sourceQuality = String(body.source_quality || '1080');
  const subtitleStyle = body.subtitle_style || 'karaoke';
  const showHookBanner = body.show_hook_banner !== false;

  if (!VALID_PRESETS.has(preset)) throw new BadRequestError(`Invalid preset "${preset}".`);
  if (!VALID_REFRAMES.has(reframeMode)) throw new BadRequestError(`Invalid reframe_mode "${reframeMode}".`);
  if (!VALID_DISCOVERY_MODES.has(discoveryMode)) throw new BadRequestError(`Invalid discovery_mode "${discoveryMode}".`);
  if (!VALID_RENDER_POLICIES.has(renderPolicy)) throw new BadRequestError(`Invalid render_policy "${renderPolicy}".`);
  if (!VALID_REASONINGS.has(hermesReasoning)) throw new BadRequestError(`Invalid hermes_reasoning "${hermesReasoning}".`);
  if (!VALID_SOURCE_QUALITIES.has(sourceQuality)) throw new BadRequestError(`Invalid source_quality "${sourceQuality}".`);
  if (!VALID_SUBTITLE_STYLES.has(subtitleStyle)) throw new BadRequestError(`Invalid subtitle_style "${subtitleStyle}".`);

  const parsedTopN = body.render_top_n == null ? 6 : Number(body.render_top_n);
  const renderTopN = Number.isFinite(parsedTopN) ? Math.max(0, Math.min(200, Math.round(parsedTopN))) : 6;
  const parsedMinScore = body.min_score == null ? 55 : Number(body.min_score);
  const minScore = Number.isFinite(parsedMinScore) ? Math.max(0, Math.min(95, Math.round(parsedMinScore))) : 55;
  const targetCount = Math.max(1, Math.min(200, Number(body.target_count) || 4));
  const sourceKey = sourceType === 'url' ? canonicalizeStreamUrl(streamUrl) : null;

  return {
    source_type: sourceType,
    stream_url: sourceType === 'file' ? (streamUrl || `file://${path.basename(sourcePath)}`) : streamUrl,
    source_path: sourcePath,
    source_key: sourceKey,
    title: String(body.title || (sourcePath ? path.basename(sourcePath) : 'Untitled stream')).slice(0, 200),
    preset,
    reframe_mode: reframeMode,
    discovery_mode: discoveryMode,
    render_policy: renderPolicy,
    render_top_n: renderTopN,
    min_score: minScore,
    hermes_reasoning: hermesReasoning,
    hermes_model: hermesModelRaw,
    source_quality: sourceQuality,
    subtitle_style: subtitleStyle,
    show_hook_banner: showHookBanner,
    target_count: targetCount,
  };
}

export function parseManualClipWindow(body, dur) {
  let startSec;
  let endSec;
  if (body.peak_sec != null && body.start_sec == null) {
    const peak = Number(body.peak_sec);
    if (!Number.isFinite(peak) || peak < 0 || peak > dur) {
      throw new BadRequestError('peak_sec must fall within source duration.');
    }
    startSec = Math.max(0, peak - 12);
    endSec = Math.min(dur, Math.max(startSec + Math.min(dur, 18), peak + 8));
  } else {
    startSec = Number(body.start_sec);
    endSec = Number(body.end_sec);
  }
  const minClip = Math.min(dur, 2);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 ||
      endSec > dur + 0.25 || (endSec - startSec) < minClip || (endSec - startSec) > 60) {
    throw new BadRequestError(`Clip window [${startSec}, ${endSec}] must be 2s..60s within [0, ${dur.toFixed(1)}s].`);
  }
  return {
    start: Number(startSec.toFixed(2)),
    end: Number(Math.min(dur, endSec).toFixed(2)),
  };
}

export function parseMoreClipsOptions(body) {
  return {
    mode: body.mode === 'all_best' ? 'all_best' : 'fixed',
    count: Math.max(1, Math.min(200, Number(body.count) || 8)),
    renderTopN: Math.max(0, Math.min(50, Number(body.render_top_n) || 0)),
    minScore: body.min_score != null ? Math.max(0, Math.min(95, Number(body.min_score))) : null,
  };
}
