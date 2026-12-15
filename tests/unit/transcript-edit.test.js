import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getJobBundle, replaceTranscript } from '../../server/db.js';
import { updateJob } from '../../server/db/repositories.js';
import { parseTranscriptSegmentEdit } from '../../server/http/validators.js';
import { commitTranscriptPayload } from '../../server/pipeline/transcript-commit.js';
import { withIsolatedApp } from '../helpers/test-env.js';

test('transcript edit parser preserves timings by index and proportionally redistributes new word counts', () => {
  const existing = {
    start_sec: 10,
    end_sec: 20,
    text: 'old words here',
    words: [
      { start: 10, end: 12, word: 'old', probability: 0.9 },
      { start: 12, end: 15, word: 'words', probability: 0.8 },
      { start: 15, end: 20, word: 'here', probability: 0.7 },
    ],
  };
  const sameCount = parseTranscriptSegmentEdit({ text: 'new words here' }, existing);
  assert.equal(sameCount.text, 'new words here');
  assert.deepEqual(sameCount.words.map(w => [w.start, w.end]), [[10, 12], [12, 15], [15, 20]]);
  assert.equal(sameCount.words[0].probability, 0.9);

  const moreWords = parseTranscriptSegmentEdit({ text: 'one two three four five' }, existing);
  assert.equal(moreWords.words.length, 5);
  assert.equal(moreWords.words[0].start, 10);
  assert.equal(moreWords.words[4].end, 20);
  assert.equal(moreWords.words[4].probability, undefined);

  const explicit = parseTranscriptSegmentEdit({
    words: [{ word: 'kept', start: 11, end: 13, probability: 0.5 }],
  }, existing);
  assert.deepEqual(explicit.words, [{ start: 11, end: 13, word: 'kept', probability: 0.5 }]);

  assert.throws(() => parseTranscriptSegmentEdit({ text: '   ' }, existing));
  assert.throws(() => parseTranscriptSegmentEdit({}, existing));
  assert.throws(() => parseTranscriptSegmentEdit({ words: [] }, existing));
});

async function seedJob(base, db) {
  const createRes = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/demo.mp4', authorized: true }),
  });
  assert.equal(createRes.status, 201);
  const { id: jobId } = await createRes.json();
  updateJob(db, jobId, { status: 'done', duration_sec: 60 });
  return jobId;
}

test('An empty transcription retry preserves the last good transcript', async () => {
  await withIsolatedApp('clipsmith-transcript-retry-', async ({ base, db }) => {
    const jobId = await seedJob(base, db);
    replaceTranscript(db, jobId, [{ start_sec: 1, end_sec: 3, text: 'Last good transcript.' }]);
    assert.throws(() => commitTranscriptPayload(db, jobId, { segments: [] }), /No speech detected/);
    const saved = getJobBundle(db, jobId, { includeRuns: false }).transcript;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].text, 'Last good transcript.');
  });
});

test('editing a transcript segment updates words, archives overlapping rendered clips, and leaves others rendered', async () => {
  await withIsolatedApp('clipsmith-transcript-edit-', async ({ base, db, tmpRoot }) => {
    const { replaceTranscript } = await import('../../server/db.js');
    const jobId = await seedJob(base, db);
    replaceTranscript(db, jobId, [
      {
        start_sec: 4, end_sec: 14, text: 'Wait for this clutch moment now.',
        words: [
          { start: 4, end: 5.5, word: 'Wait', probability: 0.98 },
          { start: 5.5, end: 7, word: 'for', probability: 0.95 },
          { start: 7, end: 9, word: 'this', probability: 0.9 },
          { start: 9, end: 11, word: 'clutch', probability: 0.42 },
          { start: 11, end: 14, word: 'moment', probability: 0.88 },
        ],
      },
      { start_sec: 40, end_sec: 50, text: 'Later segment stays untouched here.' },
    ]);

    const makeManual = async (start, end, hook) => {
      const res = await fetch(`${base}/api/jobs/${jobId}/clips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_sec: start, end_sec: end, hook }),
      });
      assert.equal(res.status, 201);
      const { clip } = await res.json();
      const renderedPath = path.join(tmpRoot, 'jobs', jobId, 'clips', `${clip.id}.mp4`);
      fs.mkdirSync(path.dirname(renderedPath), { recursive: true });
      fs.writeFileSync(renderedPath, 'rendered-bytes');
      db.prepare(`UPDATE clips SET render_status='rendered', render_path=?, render_url=? WHERE id=?`)
        .run(renderedPath, `/media/jobs/${jobId}/clips/${clip.id}.mp4`, clip.id);
      return { clip, renderedPath };
    };
    const overlapping = await makeManual(4, 14, 'Overlapping clip');
    const distant = await makeManual(40, 50, 'Distant clip');

    const bundle = await (await fetch(`${base}/api/jobs/${jobId}`)).json();
    const segment = bundle.transcript.find(s => s.text.includes('clutch'));
    assert.ok(segment, 'seeded segment should exist');
    assert.equal(segment.words.length, 5, 'single-job bundle should include word timings');

    const editRes = await fetch(`${base}/api/jobs/${jobId}/transcript/${segment.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Wait for this amazing moment now.' }),
    });
    assert.equal(editRes.status, 200);
    const edited = await editRes.json();
    assert.equal(edited.segment.text, 'Wait for this amazing moment now.');
    assert.equal(edited.segment.words.length, 6);
    assert.equal(edited.segment.words[3].word, 'amazing');
    assert.equal(edited.segment.words[0].start, 4);
    assert.deepEqual(edited.invalidatedClipIds, [overlapping.clip.id]);

    const after = await (await fetch(`${base}/api/jobs/${jobId}`)).json();
    const afterOverlap = after.clips.find(c => c.id === overlapping.clip.id);
    const afterDistant = after.clips.find(c => c.id === distant.clip.id);
    assert.equal(afterOverlap.render_status, 'not_rendered');
    assert.equal(afterOverlap.render_path, null);
    assert.match(afterOverlap.excerpt, /amazing/);
    assert.equal(afterDistant.render_status, 'rendered');
    assert.equal(fs.existsSync(overlapping.renderedPath), false, 'overlapping render should leave live clips dir');
    assert.equal(fs.existsSync(distant.renderedPath), true);
  });
});

test('transcript edits are rejected while the job is processing and for unknown segments', async () => {
  await withIsolatedApp('clipsmith-transcript-edit-guards-', async ({ base, db }) => {
    const { replaceTranscript } = await import('../../server/db.js');
    const jobId = await seedJob(base, db);
    replaceTranscript(db, jobId, [
      { start_sec: 4, end_sec: 10, text: 'Some spoken words here.' },
    ]);
    const bundle = await (await fetch(`${base}/api/jobs/${jobId}`)).json();
    const segment = bundle.transcript[0];

    updateJob(db, jobId, { status: 'processing' });
    const busyRes = await fetch(`${base}/api/jobs/${jobId}/transcript/${segment.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Edited while busy.' }),
    });
    assert.equal(busyRes.status, 409);

    updateJob(db, jobId, { status: 'done' });
    const missingRes = await fetch(`${base}/api/jobs/${jobId}/transcript/00000000-0000-0000-0000-000000000000`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Edited missing segment.' }),
    });
    assert.equal(missingRes.status, 404);

    const emptyRes = await fetch(`${base}/api/jobs/${jobId}/transcript/${segment.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(emptyRes.status, 400);
  });
});
