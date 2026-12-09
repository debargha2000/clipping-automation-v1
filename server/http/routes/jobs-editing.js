import { withTransaction } from '../../db/connection.js';
import { appendClips, getClipById, listHermesMemory, nextBatchIndex } from '../../db/repositories.js';
import { buildHookFromText, inferTagsFromText, scoreClipCalibrated } from '../../hermes.js';
import { buildExcerptForWindow, fmtTime } from '../../hermes/transcript.js';
import { getDataDirs } from '../../paths.js';
import { prepareClipSubtitles } from '../../pipeline/media.js';
import { archiveRemovedClipFiles } from '../../pipeline/reconcile.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import {
  assertJobIdle,
  parseHookInput,
  parseManualClipWindow,
  parseTranscriptSegmentEdit,
  requireJobBundle,
  requireUuid,
} from '../validators.js';

export async function handleJobEditingRoutes({ req, res, pathname, db }) {
  const transcriptEditMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/transcript\/([^/]+)$/);
  if (transcriptEditMatch && req.method === 'PUT') {
    const jobId = requireUuid(transcriptEditMatch[1]);
    const segmentId = requireUuid(transcriptEditMatch[2], 'Invalid transcript segment id');
    const bundle = requireJobBundle(db, jobId, { includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the active/paused job pipeline to finish (or cancel it) before editing the transcript.');
    const segment = bundle.transcript.find(s => s.id === segmentId);
    if (!segment) throw new NotFoundError('Transcript segment not found for this job.');
    const body = await readJsonBody(req);
    const parsed = parseTranscriptSegmentEdit(body, segment);
    const updatedTranscript = bundle.transcript.map(s => (s.id === segmentId ? { ...s, text: parsed.text, words: parsed.words } : s));
    const segStart = Number(segment.start_sec);
    const segEnd = Number(segment.end_sec);
    const overlapping = bundle.clips.filter(c => Number(c.start_sec) < segEnd && Number(c.end_sec) > segStart);
    const renderedOverlapping = overlapping.filter(c => c.render_status === 'rendered');

    withTransaction(db, () => {
      db.prepare('UPDATE transcript_segments SET text = ?, words_json = ? WHERE id = ? AND job_id = ?')
        .run(parsed.text, JSON.stringify(parsed.words), segmentId, jobId);
      const updRendered = db.prepare(`
        UPDATE clips SET excerpt = ?, render_status = 'not_rendered', render_path = NULL, render_url = NULL,
          render_check_json = NULL, render_checksum = NULL
        WHERE id = ?
      `);
      const updPending = db.prepare('UPDATE clips SET excerpt = ? WHERE id = ?');
      for (const clip of overlapping) {
        const excerpt = buildExcerptForWindow(updatedTranscript, Number(clip.start_sec), Number(clip.end_sec));
        if (clip.render_status === 'rendered') updRendered.run(excerpt, clip.id);
        else updPending.run(excerpt, clip.id);
      }
    });

    if (renderedOverlapping.length > 0) {
      try {
        archiveRemovedClipFiles(jobId, renderedOverlapping.map(c => c.id), {
          jobsDir: getDataDirs().jobsDir,
          reason: 'transcript-edit',
        });
      } catch {}
    }
    const freshClips = overlapping.map(c => getClipById(db, c.id)).filter(Boolean);
    if (freshClips.length > 0) {
      prepareClipSubtitles(db, jobId, freshClips, updatedTranscript, {
        subtitleStyle: bundle.job.subtitle_style || 'karaoke',
        showHookBanner: bundle.job.show_hook_banner !== false,
      });
    }
    sendJson(res, 200, {
      ok: true,
      segment: updatedTranscript.find(s => s.id === segmentId),
      invalidatedClipIds: renderedOverlapping.map(c => c.id),
    });
    return true;
  }

  const manualClipMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/clips$/);
  if (manualClipMatch && req.method === 'POST') {
    const jobId = requireUuid(manualClipMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeRuns: false });
    assertJobIdle(bundle.job, 'Wait for the running/paused job pipeline to finish (or cancel it) before adding manual clips.');
    const dur = Number(bundle.job.duration_sec || 0);
    if (!Number.isFinite(dur) || dur <= 0) throw new BadRequestError('Job duration is not available yet.');
    const body = await readJsonBody(req);
    const { start, end } = parseManualClipWindow(body, dur);

    const excerpt = buildExcerptForWindow(bundle.transcript, start, end);
    const rawHook = body.hook == null ? '' : String(body.hook);
    const hook = rawHook.trim() ? parseHookInput(rawHook) : buildHookFromText(excerpt || 'Manual highlight pick', bundle.job.preset);
    const caption = String(body.caption || '').trim() || `${hook}\n\n${(excerpt || '#shorts').slice(0, 140)}`;
    const tags = Array.isArray(body.tags) && body.tags.length > 0 ? body.tags.slice(0, 3) : inferTagsFromText(excerpt, bundle.job.preset);
    const memory = listHermesMemory(db);
    const scored = scoreClipCalibrated({ baseScore: 75, tags, hook, memory, sampleCount: 1 });
    const batchIdx = Math.max(1, nextBatchIndex(db, jobId) - 1);

    const [inserted] = appendClips(db, jobId, [{
      start_sec: start,
      end_sec: end,
      duration_sec: Number((end - start).toFixed(2)),
      start_label: fmtTime(start),
      end_label: fmtTime(end),
      hook,
      caption,
      excerpt,
      rationale: String(body.rationale || `Manual peak clip picked at ${fmtTime(start)}–${fmtTime(end)}.`),
      tags,
      thumbnail_concept: `Vertical frame at ${fmtTime(start)}`,
      render_status: 'not_rendered',
      ...scored,
    }], batchIdx);
    prepareClipSubtitles(db, jobId, [inserted], bundle.transcript, {
      subtitleStyle: bundle.job.subtitle_style || 'karaoke',
      showHookBanner: bundle.job.show_hook_banner !== false,
    });
    sendJson(res, 201, { clip: requireJobBundle(db, jobId).clips.find(c => c.id === inserted.id) });
    return true;
  }

  return false;
}
