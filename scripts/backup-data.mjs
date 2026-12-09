#!/usr/bin/env node
import path from 'node:path';
import { createDataBackup } from '../server/infra/backup.js';
import { getDataDirs, PROJECT_ROOT } from '../server/paths.js';

function parseArgs(argv) {
  const args = { out: null, skipUploads: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') args.out = argv[++i] || null;
    else if (arg === '--skip-uploads') args.skipUploads = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!args.out) args.out = arg;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('Usage: node scripts/backup-data.mjs [--out <backup-dir>] [--skip-uploads]');
  console.log('Default destination: <repo>/backups/clipsmith-<timestamp>');
  process.exit(0);
}

const { dataDir } = getDataDirs();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destDir = args.out
  ? path.resolve(args.out)
  : path.join(PROJECT_ROOT, 'backups', `clipsmith-${stamp}`);

try {
  const result = createDataBackup({ dataDir, destDir, includeUploads: !args.skipUploads });
  console.log(JSON.stringify({
    ok: true,
    backupDir: result.destDir,
    createdAt: result.manifest.createdAt,
    dbBytes: result.manifest.db?.bytes ?? 0,
    jobsFiles: result.manifest.jobs.files,
    uploadsFiles: result.manifest.uploads?.files ?? 0,
  }, null, 2));
} catch (err) {
  console.error(`Backup failed: ${err?.message || err}`);
  process.exit(1);
}
