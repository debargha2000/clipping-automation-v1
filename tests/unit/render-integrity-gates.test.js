import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase, createJobRecord, getClipById, replaceClips } from '../../server/db.js';
import { computeFileSha256 } from '../../server/infra/fs-cache.js';
import { updateJob } from '../../server/db/repositories.js';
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

async function markRenderedWithChecksum(db, tmpRoot, jobId, clip, content) {
  const renderedPath = path.join(tmpRoot, 'jobs', jobId, 'clips', `${clip.id}.mp4`);
  fs.mkdirSync(path.dirname(renderedPath), { recursive: true });
  fs.writeFileSync(renderedPath, content);
  const checksum = await computeFileSha256(renderedPath);
  db.prepare(`UPDATE clips SET render_status='rendered', render_path=?, render_url=?, render_checksum=? WHERE id=?`)
    .run(renderedPath, `/media/jobs/${jobId}/clips/${clip.id}.mp4`, checksum, clip.id);
  return { renderedPath, checksum };
}

test('per-clip download serves intact output but rejects and demotes tampered output', async () => {
  await withIsolatedApp('clipsmith-download-integrity-', async ({ base, db, tmpRoot }) => {
    const { jobId, clip } = await createDoneJobWithManualClip(base, db, 'Integrity clip');
    const { renderedPath } = await markRenderedWithChecksum(db, tmpRoot, jobId, clip, 'intended rendered bytes');

    const okRes = await fetch(`${base}/api/clips/${clip.id}/download`);
    assert.equal(okRes.status, 200);
    assert.equal(await okRes.text(), 'intended rendered bytes');
    assert.equal(getClipById(db, clip.id).render_status, 'rendered');

    fs.appendFileSync(renderedPath, Buffer.from('tampered'));
    const badRes = await fetch(`${base}/api/clips/${clip.id}/download`);
    assert.equal(badRes.status, 409);
    const demoted = getClipById(db, clip.id);
    assert.equal(demoted.render_status, 'not_rendered');
    assert.equal(demoted.render_path, null);
    assert.equal(demoted.render_checksum, null);
  });
});

test('batch ZIP excludes and demotes checksum-mismatched clips but keeps intact clips', async () => {
  await withIsolatedApp('clipsmith-zip-integrity-', async ({ base, db, tmpRoot }) => {
    const { jobId, clip: goodClip } = await createDoneJobWithManualClip(base, db, 'Good clip');
    await markRenderedWithChecksum(db, tmpRoot, jobId, goodClip, 'good rendered bytes');

    const manualRes = await fetch(`${base}/api/jobs/${jobId}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_sec: 20, end_sec: 30, hook: 'Bad clip' }),
    });
    assert.equal(manualRes.status, 201);
    const { clip: badClip } = await manualRes.json();
    const { renderedPath: badPath } = await markRenderedWithChecksum(db, tmpRoot, jobId, badClip, 'bad rendered bytes');
    fs.appendFileSync(badPath, Buffer.from('tampered'));

    const zipRes = await fetch(`${base}/api/jobs/${jobId}/batch`);
    assert.equal(zipRes.status, 200);
    const zipText = Buffer.from(await zipRes.arrayBuffer()).toString('latin1');
    assert.match(zipText, /good_clip\.mp4/);
    assert.doesNotMatch(zipText, /bad_clip\.mp4/);

    assert.equal(getClipById(db, goodClip.id).render_status, 'rendered');
    const demoted = getClipById(db, badClip.id);
    assert.equal(demoted.render_status, 'not_rendered');
    assert.equal(demoted.render_path, null);
  });
});

test('startup sweep demotes rendered clips whose files are missing', async () => {
  const db = createDatabase(':memory:');
  try {
    const bundle = createJobRecord(db, {
      source_type: 'file', stream_url: 'file://demo.mp4', source_path: 'C:\\tmp\\demo.mp4',
      title: 'Sweep', preset: 'gaming', reframe_mode: 'blur_fit', target_count: 1,
    });
    const [clip] = replaceClips(db, bundle.job.id, [{
      hook: 'Missing clip', caption: 'c', rationale: 'r', tags: ['clutch_play'],
      score: 80, duration_sec: 10, start_sec: 0, end_sec: 10,
      start_label: '0:00', end_label: '0:10', thumbnail_concept: '',
      render_status: 'rendered', render_path: path.join(os.tmpdir(), 'clipsmith-definitely-missing-render.mp4'),
    }], { archiveOrphans: false });

    const report = await verifyRecoveredRenderedOutputs(db);
    assert.equal(report.checked, 1);
    assert.equal(report.demoted, 1);
    const after = getClipById(db, clip.id);
    assert.equal(after.render_status, 'not_rendered');
    assert.equal(after.render_path, null);
  } finally {
    db.close();
  }
});
