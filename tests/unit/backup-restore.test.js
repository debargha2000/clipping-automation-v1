import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDataBackup, restoreDataBackup, validateBackupDir } from '../../server/infra/backup.js';
import { withIsolatedApp } from '../helpers/test-env.js';

function seedDataDir(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'jobs', 'job-1', 'clips'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4'), 'rendered-bytes');
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'uploads', 'source.mp4'), 'upload-bytes');
  fs.mkdirSync(path.join(dataDir, '.ytdlp-cache'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, '.ytdlp-cache', 'cache.bin'), 'cache-bytes');

  const db = new DatabaseSync(path.join(dataDir, 'clipsmith.db'));
  try {
    db.exec('CREATE TABLE marker (value TEXT NOT NULL);');
    db.prepare('INSERT INTO marker (value) VALUES (?)').run('original');
  } finally {
    db.close();
  }
}

function readMarker(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'clipsmith.db'), { readOnly: true });
  try {
    return db.prepare('SELECT value FROM marker ORDER BY rowid DESC LIMIT 1').get()?.value;
  } finally {
    db.close();
  }
}

test('backup captures consistent DB snapshot, jobs and uploads, and excludes yt-dlp cache', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-backup-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const destDir = path.join(tmpRoot, 'backups', 'snap-1');
    seedDataDir(dataDir);

    const { manifest } = createDataBackup({ dataDir, destDir });
    assert.equal(manifest.version, 1);
    assert.ok(manifest.db?.bytes > 0);
    assert.equal(manifest.jobs.files, 1);
    assert.equal(manifest.uploads.files, 1);
    assert.deepEqual(manifest.excluded, ['.ytdlp-cache']);

    assert.equal(fs.readFileSync(path.join(destDir, 'jobs', 'job-1', 'clips', 'clip.mp4'), 'utf8'), 'rendered-bytes');
    assert.equal(fs.readFileSync(path.join(destDir, 'uploads', 'source.mp4'), 'utf8'), 'upload-bytes');
    assert.equal(fs.existsSync(path.join(destDir, '.ytdlp-cache')), false);
    const snapDb = new DatabaseSync(path.join(destDir, 'db', 'clipsmith.db'), { readOnly: true });
    try {
      assert.equal(snapDb.prepare('SELECT value FROM marker').get().value, 'original');
    } finally {
      snapDb.close();
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('restore dry-run validates without changing data; forced restore swaps in backup and moves current data aside', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-restore-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const destDir = path.join(tmpRoot, 'backups', 'snap-1');
    seedDataDir(dataDir);
    createDataBackup({ dataDir, destDir });

    // Mutate live data after backup.
    fs.rmSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4'));
    const live = new DatabaseSync(path.join(dataDir, 'clipsmith.db'));
    try {
      live.prepare('INSERT INTO marker (value) VALUES (?)').run('mutated');
    } finally {
      live.close();
    }
    assert.equal(readMarker(dataDir), 'mutated');

    const validated = validateBackupDir(destDir);
    assert.equal(validated.manifest.version, 1);

    const dryRun = restoreDataBackup({ backupDir: destDir, dataDir, force: false });
    assert.equal(dryRun.dryRun, true);
    assert.equal(readMarker(dataDir), 'mutated', 'dry run must not change live data');
    assert.equal(fs.existsSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4')), false);

    const restored = restoreDataBackup({ backupDir: destDir, dataDir, force: true });
    assert.equal(restored.dryRun, false);
    assert.equal(restored.integrity, 'ok');
    assert.ok(restored.previousDir && fs.existsSync(restored.previousDir), 'previous data should be preserved aside');
    assert.equal(readMarker(dataDir), 'original');
    assert.equal(fs.readFileSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4'), 'utf8'), 'rendered-bytes');
    assert.equal(fs.existsSync(path.join(dataDir, '.ytdlp-cache')), false, 'cache is not part of backup layout');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('backup and restore CLIs work end-to-end against CLIPSMITH_DATA_DIR', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-backup-cli-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const destDir = path.join(tmpRoot, 'backups', 'cli-snap');
    seedDataDir(dataDir);
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const env = { ...process.env, CLIPSMITH_DATA_DIR: dataDir };
    const runCli = (script, args) => {
      const res = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', script), ...args], { encoding: 'utf8', env, cwd: repoRoot });
      assert.equal(res.status, 0, `${script} ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
      return JSON.parse(res.stdout);
    };

    const backupOut = runCli('backup-data.mjs', ['--out', destDir]);
    assert.equal(backupOut.ok, true);
    assert.equal(backupOut.jobsFiles, 1);

    const dryRunOut = runCli('restore-data.mjs', [destDir]);
    assert.equal(dryRunOut.dryRun, true);

    fs.rmSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4'));
    const forcedOut = runCli('restore-data.mjs', [destDir, '--force']);
    assert.equal(forcedOut.dryRun, false);
    assert.equal(forcedOut.integrity, 'ok');
    assert.equal(fs.readFileSync(path.join(dataDir, 'jobs', 'job-1', 'clips', 'clip.mp4'), 'utf8'), 'rendered-bytes');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('backup and restore refuse overlapping directories', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-overlap-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    seedDataDir(dataDir);
    assert.throws(() => createDataBackup({ dataDir, destDir: path.join(dataDir, 'backups') }), /must not overlap/);

    const destDir = path.join(tmpRoot, 'backups', 'snap-1');
    createDataBackup({ dataDir, destDir });
    assert.throws(
      () => restoreDataBackup({ backupDir: destDir, dataDir: path.join(destDir, 'data'), force: true }),
      /must not overlap/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('POST /api/backup and GET /api/backup create and list sibling snapshots cleanly', async () => {
  await withIsolatedApp('clipsmith-http-backup-', async ({ base }) => {
    const emptyRes = await (await fetch(`${base}/api/backup`)).json();
    assert.deepEqual(emptyRes.backups, []);

    const createRes = await fetch(`${base}/api/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeUploads: true }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.ok(fs.existsSync(path.join(created.destDir, 'backup.json')));

    const listRes = await (await fetch(`${base}/api/backup`)).json();
    assert.equal(listRes.backups.length, 1);
    fs.rmSync(listRes.backupsRoot, { recursive: true, force: true });
  });
});
