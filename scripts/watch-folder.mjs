#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { collectReadyFiles, createWatchState, scanWatchEntries } from '../server/infra/watch-folder.js';

function parseArgs(argv) {
  const args = {
    dir: null,
    baseUrl: process.env.CLIPSMITH_BASE_URL || 'http://127.0.0.1:3001',
    intervalMs: 5_000,
    minAgeMs: 2_000,
    preset: 'gaming',
    reframeMode: 'dynamic_crop',
    discoveryMode: 'all_best',
    renderPolicy: 'top_n',
    subtitleStyle: 'karaoke',
    dryRun: false,
    once: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dir') args.dir = argv[++i] || null;
    else if (arg === '--base-url') args.baseUrl = argv[++i] || args.baseUrl;
    else if (arg === '--interval-ms') args.intervalMs = Math.max(500, Number(argv[++i]) || args.intervalMs);
    else if (arg === '--min-age-ms') args.minAgeMs = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--preset') args.preset = argv[++i] || args.preset;
    else if (arg === '--reframe-mode') args.reframeMode = argv[++i] || args.reframeMode;
    else if (arg === '--discovery-mode') args.discoveryMode = argv[++i] || args.discoveryMode;
    else if (arg === '--render-policy') args.renderPolicy = argv[++i] || args.renderPolicy;
    else if (arg === '--subtitle-style') args.subtitleStyle = argv[++i] || args.subtitleStyle;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--once') args.once = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!args.dir) args.dir = arg;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.dir) {
  console.error('Usage: node scripts/watch-folder.mjs <dir> [--base-url <url>] [--interval-ms <ms>] [--min-age-ms <ms>] [--preset <p>] [--dry-run] [--once]');
  console.error('Watches a folder for finished video files and submits them as ClipSmith file jobs via the local API.');
  console.error('Set CLIPSMITH_TOKEN in the environment when the server requires a mutating token. Processed files move to <dir>/processed/.');
  process.exit(args.help ? 0 : 2);
}

const watchDir = path.resolve(args.dir);
if (!fs.existsSync(watchDir)) {
  console.error(`watch directory not found: ${watchDir}`);
  process.exit(2);
}
const token = String(process.env.CLIPSMITH_TOKEN || '').trim();
const headers = token ? { 'X-ClipSmith-Token': token } : {};

async function submitFile(entry) {
  const fileBuffer = await fs.promises.readFile(entry.path);
  const uploadRes = await fetch(`${args.baseUrl}/api/upload`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(entry.name) },
    body: fileBuffer,
  });
  if (!uploadRes.ok) throw new Error(`upload failed (${uploadRes.status}): ${await uploadRes.text()}`);
  const uploaded = await uploadRes.json();

  const createRes = await fetch(`${args.baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source_type: 'file',
      source_path: uploaded.file_path,
      title: entry.name.replace(/\.[^.]+$/, ''),
      preset: args.preset,
      reframe_mode: args.reframeMode,
      discovery_mode: args.discoveryMode,
      render_policy: args.renderPolicy,
      render_top_n: 6,
      min_score: 55,
      subtitle_style: args.subtitleStyle,
      show_hook_banner: true,
      target_count: 6,
    }),
  });
  if (!createRes.ok) throw new Error(`job creation failed (${createRes.status}): ${await createRes.text()}`);
  const created = await createRes.json();
  return created.id;
}

function moveToProcessed(entry) {
  const processedDir = path.join(watchDir, 'processed');
  fs.mkdirSync(processedDir, { recursive: true });
  let dest = path.join(processedDir, entry.name);
  if (fs.existsSync(dest)) {
    dest = path.join(processedDir, `${entry.name.replace(/\.[^.]+$/, '')}-${Date.now()}${path.extname(entry.name)}`);
  }
  fs.renameSync(entry.path, dest);
  return dest;
}

let state = createWatchState();
const submitted = new Set();

async function scanOnce() {
  const entries = scanWatchEntries(watchDir).filter(e => !submitted.has(e.path));
  const { ready, state: nextState } = collectReadyFiles(state, entries, { minAgeMs: args.minAgeMs });
  state = nextState;
  for (const entry of ready) {
    submitted.add(entry.path);
    if (args.dryRun) {
      console.log(JSON.stringify({ dryRun: true, wouldSubmit: entry.name, bytes: entry.size }));
      continue;
    }
    try {
      const jobId = await submitFile(entry);
      const dest = moveToProcessed(entry);
      console.log(JSON.stringify({ ok: true, file: entry.name, jobId, movedTo: dest }));
    } catch (err) {
      submitted.delete(entry.path);
      console.error(`[watch-folder] failed to submit ${entry.name}: ${err?.message || err}`);
    }
  }
  return ready.length;
}

if (args.once) {
  // Single scan with stability pre-seeded from file age: treat aged files as ready.
  const entries = scanWatchEntries(watchDir).filter(e => !submitted.has(e.path));
  const ready = entries.filter(e => Date.now() - e.mtimeMs >= args.minAgeMs);
  for (const entry of ready) {
    if (args.dryRun) {
      console.log(JSON.stringify({ dryRun: true, wouldSubmit: entry.name, bytes: entry.size }));
      continue;
    }
    try {
      const jobId = await submitFile(entry);
      const dest = moveToProcessed(entry);
      console.log(JSON.stringify({ ok: true, file: entry.name, jobId, movedTo: dest }));
    } catch (err) {
      console.error(`[watch-folder] failed to submit ${entry.name}: ${err?.message || err}`);
    }
  }
  process.exit(0);
}

console.log(`[watch-folder] watching ${watchDir} every ${args.intervalMs}ms (dryRun=${args.dryRun}) — Ctrl+C to stop`);
const timer = setInterval(() => {
  void scanOnce().catch(err => console.error(`[watch-folder] scan failed: ${err?.message || err}`));
}, args.intervalMs);
process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
