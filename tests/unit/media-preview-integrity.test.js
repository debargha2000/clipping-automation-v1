import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, createJobRecord, getClipById, replaceClips } from '../../server/db.js';
import { updateJob } from '../../server/db/repositories.js';
import { computeFileSha256 } from '../../server/infra/fs-cache.js';
import { runProcess } from '../../server/infra/process.js';
import { resolveBinaries } from '../../server/paths.js';
import { verifyRecoveredRenderedOutputs } from '../../server/pipeline/queue.js';
import { withIsolatedApp } from '../helpers/test-env.js';

async function createDoneJobWithManualClip(base, db, hook) {
  const createRes = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/demo.mp4', authorized: true }),
  });
  assert.equal(createRes.status, 201);
  const { id: jobId } = await createRes.json();
  updateJob(db, jobId, { status: 'done', duration_sec: 60 });
  const manualRes = await fetch(`${base}/api/jobs/${jobId}/clips`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ start_sec: 4, end_sec: 14, hook }),
  });
  assert.equal(manualRes.status, 201);
  const { clip } = await manualRes.json();
  return { jobId, clip };
}

async function createProbeableTestVideo(outMp4, { durationSec = 6 } = {}) {
  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg, 'ffmpeg must be available');
  const res = await runProcess(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=1080x1920:rate=15:duration=${durationSec}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    outMp4,
  ]);
  assert.equal(res.code, 0, `Test MP4 generation failed: ${res.stderr}`);
}

test('media preview serves intact rendered output, caches the verdict, and rejects tampered output', async () => {
  await withIsolatedApp('clipsmith-media-preview-', async ({ base, db, tmpRoot }) => {
    const { jobId, clip } = await createDoneJobWithManualClip(base, db, 'Preview clip');
    const renderedPath = path.join(tmpRoot, 'jobs', jobId, 'clips', `${clip.id}.mp4`);
    fs.mkdirSync(path.dirname(renderedPath), { recursive: true });
    fs.writeFileSync(renderedPath, 'intended preview bytes');
    const checksum = await computeFileSha256(renderedPath);
    db.prepare(`UPDATE clips SET render_status='rendered', render_path=?, render_url=?, render_checksum=? WHERE id=?`)
      .run(renderedPath, `/media/jobs/${jobId}/clips/${clip.id}.mp4`, checksum, clip.id);

    const mediaUrl = `${base}/media/jobs/${jobId}/clips/${clip.id}.mp4`;
    const okRes = await fetch(mediaUrl);
    assert.equal(okRes.status, 200);
    assert.equal(Buffer.from(await okRes.arrayBuffer()).toString('utf8'), 'intended preview bytes');
    assert.equal(getClipById(db, clip.id).render_status, 'rendered');

    // Second GET and HEAD hit the positive-verdict cache path (no re-hash) and still serve.
    const cachedRes = await fetch(mediaUrl);
    assert.equal(cachedRes.status, 200);
    assert.equal(await cachedRes.text(), 'intended preview bytes');
    const headRes = await fetch(mediaUrl, { method: 'HEAD' });
    assert.equal(headRes.status, 200);

    // Tampering changes size/mtime, so the cache misses and the checksum gate demotes the clip.
    fs.appendFileSync(renderedPath, Buffer.from('tampered'));
    const badRes = await fetch(mediaUrl);
    assert.equal(badRes.status, 409);
    assert.equal((await badRes.json()).error, 'Rendered output failed integrity check; re-render required.');
    const demoted = getClipById(db, clip.id);
    assert.equal(demoted.render_status, 'not_rendered');
    assert.equal(demoted.render_path, null);
    assert.equal(demoted.render_checksum, null);

    // Non-clip artifacts are unaffected by the gate.
    const subsDir = path.join(tmpRoot, 'jobs', jobId, 'subs');
    fs.mkdirSync(subsDir, { recursive: true });
    fs.writeFileSync(path.join(subsDir, `${clip.id}.srt`), 'subtitle bytes');
    const srtRes = await fetch(`${base}/media/jobs/${jobId}/subs/${clip.id}.srt`);
    assert.equal(srtRes.status, 200);
  });
});

test('startup sweep backfills checksums for legacy rendered clips and demotes missing files', async () => {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-backfill-'));
  try {
    const realPath = path.join(fixtureDir, 'legacy-render.mp4');
    await createProbeableTestVideo(realPath, { durationSec: 6 });
    const expectedChecksum = await computeFileSha256(realPath);

    const db = createDatabase(':memory:');
    try {
      const bundle = createJobRecord(db, {
        source_type: 'file', stream_url: 'file://demo.mp4', source_path: 'C:\\tmp\\demo.mp4',
        title: 'Backfill sweep', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 2,
      });
      const [legacyClip, missingClip] = replaceClips(db, bundle.job.id, [
        {
          hook: 'Legacy clip', caption: 'c', rationale: 'r', tags: ['clutch_play'],
          score: 80, duration_sec: 6, start_sec: 0, end_sec: 6,
          start_label: '0:00', end_label: '0:06', thumbnail_concept: '',
          render_status: 'rendered', render_path: realPath,
        },
        {
          hook: 'Missing clip', caption: 'c', rationale: 'r', tags: ['clutch_play'],
          score: 70, duration_sec: 6, start_sec: 6, end_sec: 12,
          start_label: '0:06', end_label: '0:12', thumbnail_concept: '',
          render_status: 'rendered', render_path: path.join(fixtureDir, 'does-not-exist.mp4'),
        },
      ], { archiveOrphans: false });

      assert.equal(getClipById(db, legacyClip.id).render_checksum, null);

      const report = await verifyRecoveredRenderedOutputs(db);
      assert.equal(report.checked, 2);
      assert.equal(report.backfilled, 1);
      assert.equal(report.demoted, 1);

      const backfilled = getClipById(db, legacyClip.id);
      assert.equal(backfilled.render_status, 'rendered');
      assert.equal(backfilled.render_checksum, expectedChecksum);
      const demoted = getClipById(db, missingClip.id);
      assert.equal(demoted.render_status, 'not_rendered');
      assert.equal(demoted.render_path, null);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});
