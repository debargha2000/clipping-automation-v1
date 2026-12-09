import fs from 'node:fs';
import { ZipArchive } from 'archiver';
import { updateClipRenderState } from '../../db/repositories.js';
import { verifyStoredChecksum } from '../../pipeline/rendered-output-check.js';
import { buildSrtPathFromAss } from '../../subtitles.js';
import { BadRequestError } from '../errors.js';
import { safeSlug, sendJson, serveVideoFile } from '../io.js';
import { assertSourcePresent, requireJobBundle, requireUuid } from '../validators.js';

export async function handleJobExportRoutes({ req, res, reqUrl, pathname, db }) {
  const sourceMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/source$/);
  if (sourceMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const bundle = requireJobBundle(db, requireUuid(sourceMatch[1]), { includeWords: false, includeTranscript: false, includeRuns: false });
    const srcPath = assertSourcePresent(bundle, 'Source video file is not available.');
    serveVideoFile(req, res, srcPath);
    return true;
  }

  const batchMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/batch$/);
  if (batchMatch && req.method === 'GET') {
    const bundle = requireJobBundle(db, requireUuid(batchMatch[1]), { includeTranscript: false, includeRuns: false });
    const scope = reqUrl.searchParams.get('scope') || 'all';
    const batchParam = reqUrl.searchParams.get('batch');
    let rendered = bundle.clips.filter(c => c.render_status === 'rendered' && c.render_path && fs.existsSync(c.render_path));
    if (batchParam != null && batchParam !== '' && batchParam !== 'all') {
      const bNum = Number(batchParam);
      if (Number.isInteger(bNum) && bNum >= 1) {
        rendered = rendered.filter(c => Number(c.batch_index || 1) === bNum);
      }
    }
    let selected = scope === 'approved' ? rendered.filter(c => c.status === 'approved') : rendered;
    const integrityChecked = [];
    for (const clip of selected) {
      const integrity = await verifyStoredChecksum(clip);
      if (!integrity.ok) {
        updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
        continue;
      }
      integrityChecked.push(clip);
    }
    selected = integrityChecked;
    if (selected.length === 0) {
      throw new BadRequestError(
        scope === 'approved'
          ? 'No approved rendered clips to download. Approve at least one clip or download all clips.'
          : 'No rendered MP4 clips are ready yet.'
      );
    }

    const zipName = `clipsmith_${safeSlug(bundle.job.title, 'batch')}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${zipName}"`,
    });

    const archive = new ZipArchive({ zlib: { level: 5 } });
    res.on('close', () => {
      if (!res.writableEnded) {
        try { archive.abort(); } catch {}
      }
    });
    archive.on('error', err => {
      console.error('zip error', err);
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
      else res.end();
    });
    archive.pipe(res);

    const manifest = {
      job_id: bundle.job.id,
      title: bundle.job.title,
      preset: bundle.job.preset,
      exported_at: new Date().toISOString(),
      clips: [],
    };
    selected.forEach((clip, idx) => {
      const prefix = `${String(idx + 1).padStart(2, '0')}_${safeSlug(clip.hook, 'clip')}`;
      const mp4Name = `${prefix}.mp4`;
      archive.file(clip.render_path, { name: mp4Name });
      const srtPath = buildSrtPathFromAss(clip.subtitle_path);
      if (srtPath && fs.existsSync(srtPath)) archive.file(srtPath, { name: `${prefix}.srt` });
      manifest.clips.push({
        file: mp4Name,
        batch_index: clip.batch_index || 1,
        score: clip.score,
        status: clip.status,
        hook: clip.hook,
        caption: clip.caption,
        tags: clip.tags,
        rationale: clip.rationale,
        start_sec: clip.start_sec,
        end_sec: clip.end_sec,
      });
    });
    archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
    await archive.finalize();
    return true;
  }

  return false;
}
