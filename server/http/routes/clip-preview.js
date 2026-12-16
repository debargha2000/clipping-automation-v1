import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../../db/connection.js';
import { recordClipFeedbackAndLearn } from '../../hermes/memory.js';
import { promoteRenderedFile, removeFileDeferred, runProcess } from '../../infra/process.js';
import { getDataDirs, resolveBinaries } from '../../paths.js';
import { resolveCpuFallbackArgs, resolveVideoDecodeArgs, resolveVideoEncoderArgs } from '../../pipeline/framing.js';
import { computeResourcePlan } from '../../pipeline/resources.js';
import { BadRequestError } from '../errors.js';
import { readJsonBody, sendJson, serveVideoFile } from '../io.js';
import { assertSourcePresent, requireClip, requireJobBundle } from '../validators.js';

export async function handleClipPreviewAndTriageRoutes({ req, res, pathname, db }) {
  if (pathname === '/api/clips/bulk-triage' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const action = String(body.action || '');
    const bundle = requireJobBundle(db, body.job_id, { includeTranscript: false, includeRuns: false });
    const pending = bundle.clips.filter(c => c.status === 'pending');
    let targets = [];
    let targetStatus = 'approved';
    if (action === 'approve_top_n') {
      const n = Math.max(1, Math.min(50, Number(body.count) || 3));
      targets = [...pending].sort((a, b) => Number(b.score) - Number(a.score)).slice(0, n);
    } else if (action === 'reject_below') {
      const floor = Math.max(1, Math.min(99, Number(body.min_score) || 65));
      targets = pending.filter(c => Number(c.score) < floor);
      targetStatus = 'rejected';
    } else {
      throw new BadRequestError('action must be "approve_top_n" or "reject_below"');
    }
    let updates = 0;
    withTransaction(db, () => {
      const stmt = db.prepare('UPDATE clips SET status = ?, rejection_reason = ? WHERE id = ?');
      const reason = targetStatus === 'rejected' ? `Bulk rejected (< score ${Number(body.min_score) || 65})` : null;
      for (const c of targets) {
        stmt.run(targetStatus, reason, c.id);
        updates += recordClipFeedbackAndLearn(db, c, { decision: targetStatus, notes: reason || 'Bulk approve top pick' });
      }
    });
    sendJson(res, 200, { ok: true, changed: targets.length, status: targetStatus, learningUpdates: updates });
    return true;
  }

  const clipPreviewMatch = pathname.match(/^\/api\/clips\/([^/]+)\/preview$/);
  if (clipPreviewMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const clip = requireClip(db, clipPreviewMatch[1]);
    const bundle = requireJobBundle(db, clip.job_id, { includeClips: false, includeTranscript: false, includeRuns: false });
    const srcPath = assertSourcePresent(bundle, 'Original source video missing; preview unavailable.');
    const previewsDir = path.join(getDataDirs().jobsDir, clip.job_id, 'previews');
    fs.mkdirSync(previewsDir, { recursive: true });
    const previewPath = path.join(previewsDir, `${clip.id}.mp4`);
    if (!fs.existsSync(previewPath) || fs.statSync(previewPath).size === 0) {
      const { ffmpeg } = resolveBinaries();
      if (!ffmpeg) throw new BadRequestError('FFmpeg unavailable for preview transcode.');
      const start = Math.max(0, Number(clip.start_sec) || 0);
      const dur = Math.max(1, Math.min(60, (Number(clip.end_sec) || start + 5) - start));
      const tmpPreview = path.join(previewsDir, `${clip.id}.${Date.now()}.tmp.mp4`);
      const plan = await computeResourcePlan({ purpose: 'preview' });
      const useCudaZeroCopy = Boolean(plan.hw.hasCudaDecode && plan.hw.hasNvenc && plan.hw.hasScaleCuda);
      const dArgs = await resolveVideoDecodeArgs({ hwaccelOutputCuda: useCudaZeroCopy });
      const vArgs = await resolveVideoEncoderArgs({ resourcePlan: plan, purpose: 'preview', hwOutputCuda: useCudaZeroCopy });
      const encodePreview = async (dec, enc, cudaScale) => runProcess(ffmpeg, [
        '-y', ...dec, '-ss', start.toFixed(2), '-i', path.resolve(srcPath), '-t', dur.toFixed(2),
        '-vf', cudaScale ? "scale_cuda='min(480,iw)':-2:format=nv12" : "scale='min(480,iw)':-2",
        ...enc, '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', tmpPreview,
      ], { timeoutMs: 30_000 });

      let resEnc = await encodePreview(dArgs, vArgs, useCudaZeroCopy);
      if ((resEnc.code !== 0 || !fs.existsSync(tmpPreview) || fs.statSync(tmpPreview).size === 0) && (!vArgs.includes('libx264') || dArgs.length > 0 || useCudaZeroCopy)) {
        removeFileDeferred(tmpPreview);
        resEnc = await encodePreview([], resolveCpuFallbackArgs(2), false);
      }
      if (resEnc.code !== 0 || !fs.existsSync(tmpPreview) || fs.statSync(tmpPreview).size === 0) {
        removeFileDeferred(tmpPreview);
        throw new BadRequestError('Could not transcode source preview for this clip.');
      }
      await promoteRenderedFile(tmpPreview, previewPath);
    }
    serveVideoFile(req, res, previewPath);
    return true;
  }

  return false;
}
