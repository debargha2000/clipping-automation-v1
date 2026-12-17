import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { COUNT_LIMITS } from '../db/constants.js';
import { getClipById, getJobBundle } from '../db/repositories.js';
import { canonicalizeStreamUrl } from '../infra/fs-cache.js';
import { isPathInside } from '../infra/fs-ops.js';
import { isPrivateHostname } from '../infra/url-guard.js';
import { isJobActive } from '../pipeline/queue.js';
import {
  parseBoundedInteger,
  parseHookInput,
  parseManualClipWindow,
  parseMoreClipsOptions,
  parseTranscriptSegmentEdit,
} from './clip-validators.js';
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

export {
  parseBoundedInteger,
  parseHookInput,
  parseManualClipWindow,
  parseMoreClipsOptions,
  parseTranscriptSegmentEdit,
};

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
  if (isJobActive(jobId) || status === 'paused' || status === 'processing' || status === 'queued') {
    throw new ConflictError(message);
  }
}

export function assertSourcePresent(bundle, message = 'Original source video missing; cannot proceed.') {
  if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) {
    throw new BadRequestError(message);
  }
  return bundle.job.source_path;
}

export function parseHermesModelInput(rawModel) {
  const clean = rawModel ? String(rawModel).trim() : null;
  if (clean && (!/^[a-zA-Z0-9._:/~-]{1,120}$/.test(clean) || clean.startsWith('-'))) {
    throw new BadRequestError(`Invalid hermes_model "${clean}".`);
  }
  return clean;
}

export function parseHermesReasoningInput(rawReasoning, fallback = getConfig().hermes.reasoning) {
  const clean = String(rawReasoning || fallback).trim().toLowerCase();
  if (!VALID_REASONINGS.has(clean)) throw new BadRequestError(`Invalid hermes_reasoning "${clean}".`);
  return clean;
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
    if (!getConfig().server.allowPrivateUrls && isPrivateHostname(parsed.hostname)) {
      throw new BadRequestError(`Blocked source URL: host "${parsed.hostname}" is private, loopback, or reserved.`);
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
  const hermesReasoning = parseHermesReasoningInput(body.hermes_reasoning);
  const hermesModelRaw = parseHermesModelInput(body.hermes_model);
  const sourceQuality = String(body.source_quality || (sourceType === 'url' ? '720' : '1080'));
  const subtitleStyle = body.subtitle_style || 'karaoke';
  const showHookBanner = body.show_hook_banner !== false;
  const autoDeleteSource = body.auto_delete_source === true;
  const rawLang = body.source_language ? String(body.source_language).trim().toLowerCase() : '';
  const sourceLanguage = rawLang && rawLang !== 'auto' ? rawLang.slice(0, 12) : null;
  if (sourceLanguage && !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})?$/i.test(sourceLanguage)) {
    throw new BadRequestError(`Invalid source_language "${body.source_language}".`);
  }
  const vocabularyPrompt = body.vocabulary_prompt ? String(body.vocabulary_prompt).trim().slice(0, 500) || null : null;

  if (!VALID_PRESETS.has(preset)) throw new BadRequestError(`Invalid preset "${preset}".`);
  if (!VALID_REFRAMES.has(reframeMode)) throw new BadRequestError(`Invalid reframe_mode "${reframeMode}".`);
  if (!VALID_DISCOVERY_MODES.has(discoveryMode)) throw new BadRequestError(`Invalid discovery_mode "${discoveryMode}".`);
  if (!VALID_RENDER_POLICIES.has(renderPolicy)) throw new BadRequestError(`Invalid render_policy "${renderPolicy}".`);
  if (!VALID_SOURCE_QUALITIES.has(sourceQuality)) throw new BadRequestError(`Invalid source_quality "${sourceQuality}".`);
  if (!VALID_SUBTITLE_STYLES.has(subtitleStyle)) throw new BadRequestError(`Invalid subtitle_style "${subtitleStyle}".`);

  const renderTopN = parseBoundedInteger(body.render_top_n, {
    field: 'render_top_n',
    min: COUNT_LIMITS.RENDER_TOP_N_MIN,
    max: COUNT_LIMITS.RENDER_TOP_N_MAX,
    fallback: 6,
  });
  const minScore = parseBoundedInteger(body.min_score, {
    field: 'min_score',
    min: COUNT_LIMITS.MIN_SCORE_MIN,
    max: COUNT_LIMITS.MIN_SCORE_MAX,
    fallback: 55,
  });
  const targetCount = parseBoundedInteger(body.target_count, {
    field: 'target_count',
    min: COUNT_LIMITS.TARGET_COUNT_MIN,
    max: COUNT_LIMITS.TARGET_COUNT_MAX,
    fallback: COUNT_LIMITS.TARGET_COUNT_DEFAULT,
  });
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
    auto_delete_source: autoDeleteSource,
    vocabulary_prompt: vocabularyPrompt,
    source_language: sourceLanguage,
    target_count: targetCount,
  };
}
