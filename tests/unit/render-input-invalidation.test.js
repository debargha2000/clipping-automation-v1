import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { normalizeHookText } from '../../server/hermes/memory.js';
import { buildSrtPathFromAss } from '../../server/subtitles.js';
import { updateJob } from '../../server/db/repositories.js';
import { parseHookInput } from '../../server/http/validators.js';
import { withIsolatedApp } from '../helpers/test-env.js';

function findArchivedFile(rootDir, filename) {
  if (!fs.existsSync(rootDir)) return null;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const found = findArchivedFile(full, filename);
      if (found) return found;
    } else if (entry.name === filename) return full;
  }
  return null;
}

test('editing a rendered clip hook invalidates rendered output and rebuilds captions with new hook', async () => {
  await withIsolatedApp('clipsmith-render-invalidation-', async ({ base, db, tmpRoot }) => {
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
      body: JSON.stringify({ start_sec: 4, end_sec: 14, hook: 'Old punchy hook' }),
    });
    assert.equal(manualRes.status, 201);
    const { clip } = await manualRes.json();

    const renderedPath = path.join(tmpRoot, 'jobs', jobId, 'clips', `${clip.id}.mp4`);
    fs.mkdirSync(path.dirname(renderedPath), { recursive: true });
    fs.writeFileSync(renderedPath, 'not really mp4 but nonempty');
    db.prepare(`UPDATE clips SET render_status='rendered', render_path=?, render_url=?, render_check_json=?, render_checksum=? WHERE id=?`)
      .run(renderedPath, `/media/jobs/${jobId}/clips/${clip.id}.mp4`, JSON.stringify({ verifiedAt: '2026-01-01T00:00:00.000Z' }), 'sha256:old', clip.id);

    const updateRes = await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: clip.id, hook: 'New punchy hook' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.hook, 'New punchy hook');
    assert.equal(updated.render_status, 'not_rendered');
    assert.equal(updated.render_path, null);
    assert.equal(updated.render_url, null);
    assert.equal(updated.render_check, null);
    assert.equal(updated.render_checksum, null);
    assert.equal(fs.existsSync(renderedPath), false, 'old rendered output should leave the live clips directory');
    const archivedPath = findArchivedFile(path.join(tmpRoot, 'jobs', jobId, '.archive'), `${clip.id}.mp4`);
    assert.ok(archivedPath, 'superseded rendered output should be archived, not deleted');

    const assPath = updated.subtitle_path;
    assert.ok(assPath && fs.existsSync(assPath));
    const ass = fs.readFileSync(assPath, 'utf8');
    assert.match(ass, /New punchy hook/);
    assert.doesNotMatch(ass, /Old punchy hook/);
    const srtPath = buildSrtPathFromAss(assPath);
    assert.ok(srtPath && fs.existsSync(srtPath), 'SRT sibling should be rebuilt');
  });
});

test('hook input is normalized and bounded to 8 words and 90 characters', () => {
  assert.equal(parseHookInput('  Too   many\nwords here ok  '), 'Too many words here ok');
  assert.equal(normalizeHookText('one two three four five six seven eight nine ten'), 'one two three four five six seven eight');
  assert.equal(normalizeHookText('x'.repeat(120)).length, 90);
  assert.throws(() => parseHookInput('one two three four five six seven eight nine'));
  assert.throws(() => parseHookInput('   '));
  assert.throws(() => parseHookInput('x'.repeat(91)));
  assert.throws(() => parseHookInput(42));
});

test('hook edits and manual clips reject empty or over-long hooks', async () => {
  await withIsolatedApp('clipsmith-hook-validation-', async ({ base, db }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/demo.mp4', authorized: true }),
    });
    const { id: jobId } = await createRes.json();
    updateJob(db, jobId, { status: 'done', duration_sec: 60 });

    const badManual = await fetch(`${base}/api/jobs/${jobId}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_sec: 4, end_sec: 14, hook: 'one two three four five six seven eight nine' }),
    });
    assert.equal(badManual.status, 400);

    const manualRes = await fetch(`${base}/api/jobs/${jobId}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_sec: 4, end_sec: 14, hook: 'Good hook' }),
    });
    assert.equal(manualRes.status, 201);
    const { clip } = await manualRes.json();

    const badPut = await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: clip.id, hook: '   ' }),
    });
    assert.equal(badPut.status, 400);
  });
});

test('editing social caption alone does not invalidate rendered output', async () => {
  await withIsolatedApp('clipsmith-caption-no-invalidation-', async ({ base, db, tmpRoot }) => {
    const createRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/demo.mp4', authorized: true }),
    });
    const { id: jobId } = await createRes.json();
    updateJob(db, jobId, { status: 'done', duration_sec: 60 });
    const manualRes = await fetch(`${base}/api/jobs/${jobId}/clips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_sec: 4, end_sec: 14 }),
    });
    const { clip } = await manualRes.json();
    const renderedPath = `${tmpRoot}/rendered.mp4`;
    fs.writeFileSync(renderedPath, 'not really mp4 but nonempty');
    db.prepare(`UPDATE clips SET render_status='rendered', render_path=?, render_url=? WHERE id=?`)
      .run(renderedPath, `/media/jobs/${jobId}/clips/rendered.mp4`, clip.id);

    const updateRes = await fetch(`${base}/api/clips`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: clip.id, caption: 'Only social copy changes' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.render_status, 'rendered');
    assert.equal(updated.render_path, renderedPath);
    assert.equal(updated.render_url, `/media/jobs/${jobId}/clips/rendered.mp4`);
    assert.equal(fs.existsSync(renderedPath), true);
  });
});
