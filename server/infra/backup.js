import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getDiskFreeBytes } from './fs-ops.js';

const BACKUP_MANIFEST_NAME = 'backup.json';
const BACKUP_FORMAT_VERSION = 1;

function isPathInsideOrEqual(candidate, root) {
  const resolvedCandidate = path.resolve(candidate);
  const resolvedRoot = path.resolve(root);
  return resolvedCandidate === resolvedRoot || resolvedCandidate.startsWith(resolvedRoot + path.sep);
}

function assertDisjointDirs(aDir, bDir, aLabel, bLabel) {
  if (isPathInsideOrEqual(aDir, bDir) || isPathInsideOrEqual(bDir, aDir)) {
    throw new Error(`${aLabel} and ${bLabel} must not overlap`);
  }
}

function walkFiles(rootDir) {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

function summarizeDir(rootDir) {
  const files = walkFiles(rootDir);
  let bytes = 0;
  for (const file of files) {
    try { bytes += fs.statSync(file).size; } catch {}
  }
  return { files: files.length, bytes };
}

function stampNow() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function sqliteQuoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function snapshotDatabase(dbPath, destDbPath) {
  fs.mkdirSync(path.dirname(destDbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`VACUUM INTO ${sqliteQuoteLiteral(destDbPath)};`);
  } finally {
    db.close();
  }
  return { file: 'db/clipsmith.db', bytes: fs.statSync(destDbPath).size };
}

function checkDatabaseIntegrity(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    const result = row ? Object.values(row)[0] : null;
    return result === 'ok' ? 'ok' : String(result || 'unknown');
  } finally {
    db.close();
  }
}

function resolveContainedBackupPath(rootDir, relPath, label) {
  const full = path.resolve(rootDir, String(relPath || ''));
  if (!isPathInsideOrEqual(full, rootDir) || full === path.resolve(rootDir)) {
    throw new Error(`Invalid backup ${label} path "${relPath}" escapes backup directory.`);
  }
  if (fs.existsSync(full) && fs.lstatSync(full).isSymbolicLink()) {
    throw new Error(`Refusing symbolic link inside backup ${label}: ${relPath}`);
  }
  return full;
}

function assertNoEscapingSymlinks(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Refusing symlink in backup archive: ${entry.name}`);
      if (entry.isDirectory()) stack.push(full);
    }
  }
}

export function validateBackupDir(backupDir) {
  const resolvedBackup = path.resolve(backupDir);
  const manifestPath = path.join(resolvedBackup, BACKUP_MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) throw new Error(`Backup manifest not found: ${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Backup manifest is not valid JSON: ${err.message}`);
  }
  if (manifest.version !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported backup format version: ${manifest.version}`);
  }
  if (manifest.db?.file) {
    const dbSnapshot = resolveContainedBackupPath(resolvedBackup, manifest.db.file, 'database');
    if (!fs.existsSync(dbSnapshot)) throw new Error(`Backup database snapshot missing: ${manifest.db.file}`);
  }
  return { backupDir: resolvedBackup, manifest };
}

/**
 * Create a consistent backup of ClipSmith data:
 * - SQLite snapshot via VACUUM INTO (safe against WAL)
 * - jobs/ and uploads/ copied verbatim
 * - .ytdlp-cache excluded (regenerable yt-dlp HTTP cache)
 */
export function createDataBackup({ dataDir, destDir, includeUploads = true }) {
  const resolvedData = path.resolve(dataDir);
  const resolvedDest = path.resolve(destDir);
  assertDisjointDirs(resolvedData, resolvedDest, 'Data directory', 'Backup destination');

  const jobsDir = path.join(resolvedData, 'jobs');
  const uploadsDir = path.join(resolvedData, 'uploads');
  const dbPath = path.join(resolvedData, 'clipsmith.db');
  const jobsSummary = summarizeDir(jobsDir);
  const uploadsSummary = includeUploads ? summarizeDir(uploadsDir) : { files: 0, bytes: 0 };
  const dbBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const totalBytes = jobsSummary.bytes + uploadsSummary.bytes + dbBytes;

  const freeBytes = getDiskFreeBytes(path.dirname(resolvedDest));
  if (freeBytes != null && freeBytes > 0 && freeBytes < totalBytes * 1.05) {
    throw new Error(`Not enough free disk space for backup (needs ~${(totalBytes / 1e9).toFixed(2)} GB, ${(freeBytes / 1e9).toFixed(2)} GB free)`);
  }

  fs.mkdirSync(resolvedDest, { recursive: true });
  const db = fs.existsSync(dbPath)
    ? snapshotDatabase(dbPath, path.join(resolvedDest, 'db', 'clipsmith.db'))
    : null;

  const copyTree = (srcDir, destSubdir) => {
    if (!fs.existsSync(srcDir)) return;
    fs.cpSync(srcDir, path.join(resolvedDest, destSubdir), { recursive: true, dereference: false });
  };
  copyTree(jobsDir, 'jobs');
  if (includeUploads) copyTree(uploadsDir, 'uploads');

  const manifest = {
    version: BACKUP_FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    db,
    jobs: jobsSummary,
    uploads: includeUploads ? uploadsSummary : null,
    excluded: ['.ytdlp-cache'],
  };
  fs.writeFileSync(path.join(resolvedDest, BACKUP_MANIFEST_NAME), JSON.stringify(manifest, null, 2), 'utf8');
  return { destDir: resolvedDest, manifest };
}

/**
 * Restore a backup into dataDir.
 * Without force this is a dry run that only validates the backup.
 * With force, current data is moved aside (pre-restore sibling) before the staged restore is swapped in.
 * Stop the ClipSmith server before forcing a restore.
 */
export function restoreDataBackup({ backupDir, dataDir, force = false }) {
  const { backupDir: resolvedBackup, manifest } = validateBackupDir(backupDir);
  const resolvedData = path.resolve(dataDir);
  assertDisjointDirs(resolvedBackup, resolvedData, 'Backup directory', 'Data directory');

  if (!force) {
    return {
      dryRun: true,
      backupDir: resolvedBackup,
      manifest,
      message: 'Dry run only. Re-run with force (and the server stopped) to restore.',
    };
  }

  const parentDir = path.dirname(resolvedData);
  const baseName = path.basename(resolvedData);
  const stamp = stampNow();
  const stagingDir = path.join(parentDir, `${baseName}.restore-tmp-${stamp}`);
  const asideDir = path.join(parentDir, `${baseName}.pre-restore-${stamp}`);

  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    if (manifest.db?.file) {
      const dbSrc = resolveContainedBackupPath(resolvedBackup, manifest.db.file, 'database');
      fs.copyFileSync(dbSrc, path.join(stagingDir, 'clipsmith.db'));
    }
    // Physical layout in the backup mirrors dataDir subdirectories.
    for (const subdir of ['jobs', 'uploads']) {
      const srcDir = path.join(resolvedBackup, subdir);
      if (fs.existsSync(srcDir)) {
        assertNoEscapingSymlinks(srcDir);
        fs.cpSync(srcDir, path.join(stagingDir, subdir), { recursive: true, dereference: false });
      }
    }
    const stagedDb = path.join(stagingDir, 'clipsmith.db');
    const integrity = fs.existsSync(stagedDb) ? checkDatabaseIntegrity(stagedDb) : 'no-db';
    if (integrity !== 'ok' && integrity !== 'no-db') {
      throw new Error(`Staged database failed integrity check: ${integrity}`);
    }

    let previousDir = null;
    if (fs.existsSync(resolvedData)) {
      fs.renameSync(resolvedData, asideDir);
      previousDir = asideDir;
    }
    try {
      fs.renameSync(stagingDir, resolvedData);
    } catch (err) {
      if (previousDir && fs.existsSync(previousDir) && !fs.existsSync(resolvedData)) {
        try { fs.renameSync(previousDir, resolvedData); previousDir = null; } catch {}
      }
      throw err;
    }
    return { dryRun: false, backupDir: resolvedBackup, manifest, previousDir, integrity };
  } catch (err) {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    throw err;
  }
}
