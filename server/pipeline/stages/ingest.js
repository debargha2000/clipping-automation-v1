import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, updateJob } from '../../db/repositories.js';
import { canonicalizeStreamUrl, computeFileSha256, linkOrCopyFile } from '../../infra/fs-cache.js';
import { runProcess } from '../../infra/process.js';
import { resolveBinaries } from '../../paths.js';
import { probeMedia } from '../media.js';
import { extractYtdlpSignals } from '../signals.js';

export async function executeIngestStage({ db, jobId, jobsDir, jobDir, fromStage, registerChild }) {
  const currentJob = getJobBundle(db, jobId).job;
  let sourcePath = currentJob.source_path;

  if (currentJob.source_type === 'file') {
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new Error(`Uploaded or local video file not found: ${sourcePath || '(missing)'}`);
    }
    const sourceKey = currentJob.source_key || await computeFileSha256(sourcePath);
    const meta = await probeMedia(sourcePath, { onChild: registerChild });
    if (!meta.hasAudio) {
      throw new Error('Source video has no audio track. Audio is required for transcription and caption sync.');
    }
    updateJob(db, jobId, {
      source_key: sourceKey,
      duration_sec: meta.durationSec,
      video_width: meta.width,
      video_height: meta.height,
    });
    return `Validated local file (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s).`;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(currentJob.stream_url);
  } catch {
    throw new Error('Invalid URL format. Provide a valid http(s) URL or upload a local video file.');
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error(`Unsupported URL scheme "${parsedUrl.protocol}". Only http/https links or local files are allowed.`);
  }

  const sourceKey = currentJob.source_key || canonicalizeStreamUrl(currentJob.stream_url);
  if (sourceKey) updateJob(db, jobId, { source_key: sourceKey });

  if (fromStage !== 'ingest' && sourceKey) {
    const reusable = findReusableSourceJob(db, sourceKey, jobId);
    if (reusable?.source_path && fs.existsSync(reusable.source_path)) {
      const ext = path.extname(reusable.source_path) || '.mp4';
      const localCopy = path.join(jobDir, `source${ext}`);
      linkOrCopyFile(reusable.source_path, localCopy);
      const cachedSrcSig = path.join(jobsDir, reusable.id, 'source_signals.json');
      if (fs.existsSync(cachedSrcSig)) {
        try { fs.copyFileSync(cachedSrcSig, path.join(jobDir, 'source_signals.json')); } catch {}
      }
      const meta = await probeMedia(localCopy, { onChild: registerChild });
      if (meta.hasAudio) {
        updateJob(db, jobId, {
          source_key: sourceKey,
          source_path: localCopy,
          duration_sec: meta.durationSec,
          video_width: meta.width,
          video_height: meta.height,
        });
        return `Reused cached VOD media from job ${reusable.id.slice(0, 8)} (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s).`;
      }
    }
  }

  const { ytdlp } = resolveBinaries();
  if (!ytdlp) throw new Error('yt-dlp binary not found on this machine.');

  const { ytdlpIdleTimeoutMs, ytdlpMaxFilesizeMb } = getConfig().media;
  const metaRes = await runProcess(ytdlp, [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    currentJob.stream_url,
  ], { onChild: registerChild, idleTimeoutMs: ytdlpIdleTimeoutMs });
  if (metaRes.code !== 0) {
    throw new Error(`yt-dlp metadata probe failed: ${(metaRes.stderr || metaRes.stdout).trim().slice(-400)}`);
  }
  let info = {};
  try { info = JSON.parse(metaRes.stdout); } catch {}
  if (info.is_live) {
    throw new Error('Source is currently a live stream. ClipSmith processes finished VODs/recordings; wait until the stream ends or use a local video file.');
  }

  const ytSignals = extractYtdlpSignals(info);
  if (ytSignals.heatmap.length > 0 || ytSignals.chapters.length > 0) {
    try {
      fs.writeFileSync(path.join(jobDir, 'source_signals.json'), JSON.stringify(ytSignals));
    } catch {}
  }

  const expectedBytes = Number(info.filesize_approx || info.filesize || 0);
  if (expectedBytes > 0) {
    try {
      const stats = fs.statfsSync(jobDir);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      if (freeBytes > 0 && freeBytes < expectedBytes * 1.2) {
        throw new Error(`Not enough free disk space to download this video (needs ~${(expectedBytes / 1e9).toFixed(1)} GB, ${(freeBytes / 1e9).toFixed(1)} GB free in the data directory). Free space or pick a shorter/lower-quality source.`);
      }
    } catch (err) {
      if (String(err?.message || '').startsWith('Not enough free disk space')) throw err;
    }
  }

  const dlArgs = [
    '--no-playlist',
    '-f', 'bv*[height<=1080]+ba/b[height<=1080]/b',
    '--merge-output-format', 'mp4',
    '--print', 'after_move:filepath',
    '-o', path.join(jobDir, 'source.%(ext)s'),
  ];
  if (ytdlpMaxFilesizeMb > 0) dlArgs.push('--max-filesize', `${ytdlpMaxFilesizeMb}M`);
  dlArgs.push(currentJob.stream_url);

  const dlRes = await runProcess(ytdlp, dlArgs, { onChild: registerChild, idleTimeoutMs: ytdlpIdleTimeoutMs });
  if (dlRes.code !== 0) {
    throw new Error(`yt-dlp download failed: ${(dlRes.stderr || dlRes.stdout).trim().slice(-400)}`);
  }

  const printedPath = dlRes.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean).at(-1);
  if (printedPath && fs.existsSync(printedPath)) {
    sourcePath = printedPath;
  } else {
    const candidates = fs.readdirSync(jobDir)
      .filter(f => f.startsWith('source.') && !f.endsWith('.part') && !f.endsWith('.part-Frag'))
      .map(f => ({ f, m: fs.statSync(path.join(jobDir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    if (!candidates[0]) throw new Error('yt-dlp finished without producing a source media file.');
    sourcePath = path.join(jobDir, candidates[0].f);
  }

  const meta = await probeMedia(sourcePath, { onChild: registerChild });
  if (!meta.hasAudio) throw new Error('Downloaded video has no audio stream.');
  updateJob(db, jobId, {
    source_path: sourcePath,
    duration_sec: meta.durationSec,
    video_width: meta.width,
    video_height: meta.height,
  });
  const heatNote = ytSignals.heatmap.length > 0 ? `, heatmap=${ytSignals.heatmap.length} pts` : '';
  return `Acquired VOD via yt-dlp (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s${heatNote}).`;
}
