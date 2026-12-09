#!/usr/bin/env node
import { restoreDataBackup } from '../server/infra/backup.js';
import { getDataDirs } from '../server/paths.js';

function parseArgs(argv) {
  const args = { backupDir: null, force: false, dataDir: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') args.force = true;
    else if (arg === '--data-dir') args.dataDir = argv[++i] || null;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!args.backupDir) args.backupDir = arg;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.backupDir) {
  console.log('Usage: node scripts/restore-data.mjs <backup-dir> [--force] [--data-dir <dir>]');
  console.log('Without --force this is a dry run. Stop the ClipSmith server before using --force.');
  process.exit(args.help ? 0 : 2);
}

const { dataDir } = getDataDirs();
try {
  const result = restoreDataBackup({
    backupDir: args.backupDir,
    dataDir: args.dataDir || dataDir,
    force: args.force,
  });
  console.log(JSON.stringify({
    ok: true,
    dryRun: result.dryRun,
    backupCreatedAt: result.manifest.createdAt,
    integrity: result.integrity ?? null,
    previousDir: result.previousDir ?? null,
    message: result.message ?? null,
  }, null, 2));
} catch (err) {
  console.error(`Restore failed: ${err?.message || err}`);
  process.exit(1);
}
