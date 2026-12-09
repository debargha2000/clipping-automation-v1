import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertWithinDataQuota, getDataUsageBytes, pruneJobArchives, pruneStaleTempFiles } from '../../server/infra/storage-guard.js';
import { withIsolatedApp } from '../helpers/test-env.js';

function setMtime(fileOrDir, date) {
  fs.utimesSync(fileOrDir, date, date);
}

test('data usage sums nested files and quota check honors disabled, under, and over states', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-quota-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    fs.mkdirSync(path.join(dataDir, 'jobs', 'job-1'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'jobs', 'job-1', 'a.mp4'), Buffer.alloc(100));
    fs.writeFileSync(path.join(dataDir, 'db.bin'), Buffer.alloc(50));

    assert.equal(getDataUsageBytes(dataDir), 150);
    assert.equal(getDataUsageBytes(path.join(tmpRoot, 'missing')), 0);
    assert.deepEqual(assertWithinDataQuota(dataDir, 0), { ok: true, usedBytes: null, maxBytes: 0 });
    assert.equal(assertWithinDataQuota(dataDir, 150).ok, true);
    assert.equal(assertWithinDataQuota(dataDir, 151).usedBytes, 150);
    assert.throws(() => assertWithinDataQuota(dataDir, 149), /over its configured quota/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('archive pruning removes only expired archive dirs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-prune-archives-'));
  try {
    const jobsDir = path.join(tmpRoot, 'jobs');
    const oldDir = path.join(jobsDir, 'job-1', '.archive', '2025-01-01-old');
    const newDir = path.join(jobsDir, 'job-1', '.archive', '2026-12-01-new');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'clip.mp4'), Buffer.alloc(40));
    fs.writeFileSync(path.join(newDir, 'clip.mp4'), Buffer.alloc(10));
    const now = new Date('2026-12-08T00:00:00.000Z');
    setMtime(oldDir, new Date('2025-01-01T00:00:00.000Z'));
    setMtime(newDir, now);

    const result = pruneJobArchives(jobsDir, { retentionMs: 7 * 86_400_000, now: now.getTime() });
    assert.equal(result.removedDirs, 1);
    assert.equal(result.freedBytes, 40);
    assert.equal(fs.existsSync(oldDir), false);
    assert.equal(fs.existsSync(newDir), true);

    assert.deepEqual(pruneJobArchives(jobsDir, { retentionMs: 0, now: now.getTime() }), { removedDirs: 0, freedBytes: 0 });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('temp pruning removes only expired temp and partial files', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-prune-temps-'));
  try {
    const jobsDir = path.join(tmpRoot, 'jobs');
    const jobDir = path.join(jobsDir, 'job-1');
    fs.mkdirSync(jobDir, { recursive: true });
    const now = new Date('2026-12-08T00:00:00.000Z');
    const old = new Date('2026-12-01T00:00:00.000Z');
    const files = {
      staleTmp: path.join(jobDir, 'clip.123.tmp.mp4'),
      stalePartial: path.join(jobDir, 'transcript.json.partial.json'),
      staleShard: path.join(jobDir, 'transcript_shard_0.json'),
      keepVideo: path.join(jobDir, 'source.mp4'),
      freshTmp: path.join(jobDir, 'clip.456.tmp.mp4'),
    };
    for (const [name, file] of Object.entries(files)) {
      fs.writeFileSync(file, Buffer.alloc(name === 'keepVideo' ? 5 : 11));
    }
    for (const name of ['staleTmp', 'stalePartial', 'staleShard', 'keepVideo']) setMtime(files[name], old);
    setMtime(files.freshTmp, now);

    const result = pruneStaleTempFiles(jobsDir, { maxAgeMs: 24 * 3_600_000, now: now.getTime() });
    assert.equal(result.removedFiles, 3);
    assert.equal(result.freedBytes, 33);
    assert.equal(fs.existsSync(files.staleTmp), false);
    assert.equal(fs.existsSync(files.stalePartial), false);
    assert.equal(fs.existsSync(files.staleShard), false);
    assert.equal(fs.existsSync(files.keepVideo), true);
    assert.equal(fs.existsSync(files.freshTmp), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('configured data quota rejects job creation and uploads over quota', async () => {
  const prevQuota = process.env.CLIPSMITH_MAX_DATA_BYTES;
  process.env.CLIPSMITH_MAX_DATA_BYTES = '10';
  try {
    await withIsolatedApp('clipsmith-quota-http-', async ({ base }) => {
      const createRes = await fetch(`${base}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source_type: 'url', stream_url: 'https://example.com/demo.mp4', authorized: true }),
      });
      assert.equal(createRes.status, 400);
      assert.match(await createRes.text(), /over its configured quota/i);

      const uploadRes = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'clip.mp4' },
        body: Buffer.from('tiny'),
      });
      assert.equal(uploadRes.status, 400);
    });
  } finally {
    if (prevQuota === undefined) delete process.env.CLIPSMITH_MAX_DATA_BYTES;
    else process.env.CLIPSMITH_MAX_DATA_BYTES = prevQuota;
  }
});
