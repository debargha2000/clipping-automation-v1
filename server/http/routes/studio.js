import path from 'node:path';
import { getClipById, getJobBundle, updateJob } from '../../db/repositories.js';
import { readJsonSafe } from '../../infra/process.js';
import { suggestAutoBrollOverlays } from '../../pipeline/broll-auto.js';
import {
  createBrandKit, deleteBrandKit, getBrandKit, listBrandKits, saveBrandKitAsset,
} from '../../pipeline/brand-kits.js';
import {
  addClipOverlay, deleteClipOverlay, downloadBrollToLibrary, listBrollAssets,
  listClipOverlays, registerBrollAsset, searchBrollSemantic,
} from '../../pipeline/broll.js';
import { runLipSyncDubbing } from '../../pipeline/lipsync.js';
import {
  deleteVoiceoverForClip, generateClipVoiceover, getActiveVoiceoverForClip,
} from '../../pipeline/voiceover.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireClip, requireJobBundle, requireUuid } from '../validators.js';

function readBinaryPayload(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > maxBytes) {
        req.pause();
        reject(new BadRequestError(`Asset exceeds max size (${Math.round(maxBytes / 1048576)}MB)`));
        return;
      }
      chunks.push(c);
    });
    req.once('end', () => resolve(Buffer.concat(chunks)));
    req.once('error', reject);
  });
}

export async function handleStudioRoutes({ req, res, pathname, reqUrl, db, dirs }) {
  if (pathname === '/api/brand-kits' && req.method === 'GET') {
    sendJson(res, 200, { brand_kits: listBrandKits(db) });
    return true;
  }

  if (pathname === '/api/brand-kits' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const created = createBrandKit(db, {
      name: body.name,
      fontName: body.font_name,
      primaryColor: body.primary_color,
      secondaryColor: body.secondary_color,
      watermarkPosition: body.watermark_position,
      watermarkOpacity: body.watermark_opacity,
    });
    sendJson(res, 201, created);
    return true;
  }

  const kitUploadMatch = pathname.match(/^\/api\/brand-kits\/([^/]+)\/upload$/);
  if (kitUploadMatch && req.method === 'POST') {
    const kitId = requireUuid(kitUploadMatch[1], 'Invalid brand kit id');
    const kind = String(reqUrl.searchParams.get('kind') || '').trim().toLowerCase();
    const rawName = decodeURIComponent(String(req.headers['x-filename'] || reqUrl.searchParams.get('filename') || ''));
    const buf = await readBinaryPayload(req);
    try {
      const updated = saveBrandKitAsset(db, kitId, kind, path.basename(rawName), buf, { dataDir: dirs.dataDir });
      sendJson(res, 200, updated);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  const kitDelMatch = pathname.match(/^\/api\/brand-kits\/([^/]+)$/);
  if (kitDelMatch && req.method === 'DELETE') {
    const kitId = requireUuid(kitDelMatch[1], 'Invalid brand kit id');
    if (!deleteBrandKit(db, kitId, { dataDir: dirs.dataDir })) throw new NotFoundError('Brand kit not found');
    sendJson(res, 200, { deleted: true, id: kitId });
    return true;
  }

  const jobKitMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/brand-kit$/);
  if (jobKitMatch && req.method === 'PATCH') {
    const jobId = requireUuid(jobKitMatch[1]);
    requireJobBundle(db, jobId, { includeTranscript: false, includeClips: false, includeRuns: false });
    const body = await readJsonBody(req);
    const kitId = body.brand_kit_id ? requireUuid(body.brand_kit_id, 'Invalid brand_kit_id') : null;
    if (kitId && !getBrandKit(db, kitId)) throw new NotFoundError('Brand kit not found');
    updateJob(db, jobId, { brand_kit_id: kitId });
    sendJson(res, 200, { ok: true, job_id: jobId, brand_kit_id: kitId });
    return true;
  }

  if (pathname === '/api/broll' && req.method === 'GET') {
    const q = reqUrl.searchParams.get('q') || '';
    const semantic = reqUrl.searchParams.get('semantic') === '1';
    sendJson(res, 200, { assets: semantic ? await searchBrollSemantic(db, q) : listBrollAssets(db, q) });
    return true;
  }

  if (pathname === '/api/broll' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      const asset = body.remote_url
        ? await downloadBrollToLibrary(db, { url: body.remote_url, title: body.title, tags: body.tags, dataDir: dirs.dataDir })
        : await registerBrollAsset(db, { title: body.title, tags: body.tags, localPath: body.local_path });
      sendJson(res, 201, asset);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  const ovListMatch = pathname.match(/^\/api\/clips\/([^/]+)\/overlays$/);
  if (ovListMatch && req.method === 'GET') {
    const clip = requireClip(db, ovListMatch[1]);
    sendJson(res, 200, { overlays: listClipOverlays(db, clip.id) });
    return true;
  }
  if (ovListMatch && req.method === 'POST') {
    const clip = requireClip(db, ovListMatch[1]);
    const body = await readJsonBody(req);
    if (!body.asset_id) throw new BadRequestError('asset_id is required');
    const created = addClipOverlay(db, {
      clipId: clip.id,
      assetId: body.asset_id,
      startSec: body.start_sec ?? 0,
      endSec: body.end_sec ?? Math.min(clip.duration_sec, 3),
      mode: body.mode || 'cutaway',
      opacity: body.opacity ?? 1,
    });
    sendJson(res, 201, created);
    return true;
  }

  const ovAutoMatch = pathname.match(/^\/api\/clips\/([^/]+)\/overlays\/auto$/);
  if (ovAutoMatch && req.method === 'POST') {
    const clip = requireClip(db, ovAutoMatch[1]);
    const body = await readJsonBody(req);
    const bundle = getJobBundle(db, clip.job_id, { includeClips: false, includeRuns: false });
    const sigs = readJsonSafe(path.join(dirs.jobsDir, clip.job_id, 'signals.json'), {});
    const created = await suggestAutoBrollOverlays(db, {
      clip,
      transcript: bundle?.transcript || [],
      visualTimeline: sigs.visualTimeline || [],
      mode: body.mode || 'cutaway',
      maxOverlays: Math.max(1, Math.min(6, Number(body.max_overlays) || 3)),
    });
    sendJson(res, 201, { overlays: created });
    return true;
  }

  const ovDelMatch = pathname.match(/^\/api\/clips\/([^/]+)\/overlays\/([^/]+)$/);
  if (ovDelMatch && req.method === 'DELETE') {
    const clipId = requireClip(db, ovDelMatch[1]).id;
    if (!deleteClipOverlay(db, clipId, ovDelMatch[2])) throw new NotFoundError('Overlay not found');
    sendJson(res, 200, { deleted: true });
    return true;
  }

  const voMatch = pathname.match(/^\/api\/clips\/([^/]+)\/voiceover$/);
  if (voMatch && req.method === 'GET') {
    const clip = requireClip(db, voMatch[1]);
    sendJson(res, 200, { voiceover: getActiveVoiceoverForClip(db, clip.id) });
    return true;
  }
  if (voMatch && req.method === 'POST') {
    const clip = requireClip(db, voMatch[1]);
    const body = await readJsonBody(req);
    try {
      const bundle = !body.script_text ? getJobBundle(db, clip.job_id, { includeClips: false, includeRuns: false }) : null;
      const vo = await generateClipVoiceover(db, {
        clip,
        scriptText: body.script_text || null,
        transcript: bundle?.transcript || [],
        language: body.language || 'en',
        voice: body.voice || 'default',
        duckDb: body.duck_db ?? -14,
        jobsDir: dirs.jobsDir,
      });
      let lipsync = null;
      if (body.lipsync) {
        const srcVid = clip.render_path || (bundle || getJobBundle(db, clip.job_id, { includeTranscript: false, includeClips: false, includeRuns: false }))?.job?.source_path;
        lipsync = await runLipSyncDubbing({ db, clip, videoPath: srcVid, audioPath: vo.audio_path, jobsDir: dirs.jobsDir });
      }
      sendJson(res, 201, { voiceover: getActiveVoiceoverForClip(db, clip.id) || vo, lipsync });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }
  if (voMatch && req.method === 'DELETE') {
    const clip = getClipById(db, voMatch[1]);
    if (!clip) throw new NotFoundError('Clip not found');
    sendJson(res, 200, { deleted: deleteVoiceoverForClip(db, clip.id) > 0 });
    return true;
  }

  return false;
}
