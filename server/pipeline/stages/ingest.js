import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, updateJob } from '../../db/repositories.js';
import { canonicalizeStreamUrl, computeFileSha256, linkOrCopyFile } from '../../infra/fs-cache.js';
import { getDiskFreeBytes, readJsonSafe, removeFileSafeSync, runProcess } from '../../infra/process.js';
import { assertPublicSourceUrl } from '../../infra/url-guard.js';
import { resolveBinaries } from '../../paths.js';
import { probeMedia } from '../media.js';
import { createYtdlpProgressParser, formatBytes, formatEta } from '../progress.js';
import { verifyMediaContinuity } from '../seek-guard.js';
import { extractYtdlpSignals } from '../signals.js';
import { copyCachedJobArtifacts } from './signal-cache.js';

export function buildYtdlpFormat(maxHeight = 1080) {
  const h = Math.max(360, Math.min(2160, Number(maxHeight) || 1080));
  return (
    `bv*[height<=${h}][protocol!*=m3u8][vcodec^=avc]+ba[protocol!*=m3u8][acodec^=mp4a]/` +
    `bv*[height<=${h}][protocol!*=m3u8][ext=webm]+ba[protocol!*=m3u8][ext=webm]/` +
    `bv*[height<=${h}][protocol!*=m3u8]+ba[protocol!*=m3u8]/` +
    `bv*[height<=${h}]+ba/b[height<=${h}]/b`
  );
}

const SOURCE_QUALITY_HEIGHTS = { '360': 360, '480': 480, '720': 720, '1080': 1080 };

export function buildYtdlpDownloadArgs({ url, jobDir, maxHeight = 1080, maxFilesizeMb = 0, jsRuntimeArgs = [], ffmpeg = null }) {
  const args = [
    ...jsRuntimeArgs,
    ...(ffmpeg ? ['--ffmpeg-location', ffmpeg] : []),
    '--no-playlist',
    '--continue',
    '--no-quiet',
    '--progress',
    '--newline',
    '-f', buildYtdlpFormat(maxHeight),
    '--merge-output-format', 'mp4/webm/mkv',
    '--abort-on-unavailable-fragments',
    '--fragment-retries', '10',
    '--retries', '10',
    '--concurrent-fragments', '4',
    '--print', 'after_move:filepath',
    '-o', path.join(jobDir, 'source.%(ext)s'),
  ];
  if (maxFilesizeMb > 0) args.push('--max-filesize', `${maxFilesizeMb}M`);
  args.push(url);
  return args;
}

function cleanPartialSourceFiles(jobDir) {
  try {
    for (const f of fs.readdirSync(jobDir)) {
      if (f.startsWith('source') && (f.includes('.part') || f.endsWith('.ytdl'))) removeFileSafeSync(path.join(jobDir, f));
    }
  } catch {}
}

function findCompletedSourceFile(jobDir, recordedPath = null) {
  if (recordedPath && fs.existsSync(recordedPath)) return recordedPath;
  try { const hit = fs.readdirSync(jobDir).find(f => /^source\.(mp4|webm|mkv)$/i.test(f)); return hit ? path.join(jobDir, hit) : null; } catch { return null; }
}

export async function executeIngestStage({ db, jobId, jobsDir, jobDir, fromStage, resume = false, act = null, registerChild, onProgress = null }) {
  const report = (pct, note) => onProgress?.({ progress: pct, note });
  const currentJob = getJobBundle(db, jobId, { includeClips: false, includeTranscript: false, includeRuns: false }).job;
  let sourcePath = currentJob.source_path;

  if (currentJob.source_type === 'file') {
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new Error(`Uploaded or local video file not found: ${sourcePath || '(missing)'}`);
    }
    report(15, 'Inspecting uploaded local video & hashing source…');
    const sourceKey = currentJob.source_key || await computeFileSha256(sourcePath);
    const meta = await probeMedia(sourcePath, { onChild: registerChild });
    if (!meta.hasAudio) {
      throw new Error('Source video has no audio track. Audio is required for transcription and caption sync.');
    }
    report(50, 'Verifying video/audio stream continuity…');
    await verifyMediaContinuity(sourcePath, meta.durationSec, {
      baseStartTime: meta.startTime || 0,
      onChild: registerChild,
      onProgress: (done, total) => report(50 + Math.round((done / total) * 45), `Checking stream continuity (${done}/${total})…`),
    });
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
  await assertPublicSourceUrl(currentJob.stream_url, { allowPrivate: getConfig().server.allowPrivateUrls });

  const sourceKey = currentJob.source_key || canonicalizeStreamUrl(currentJob.stream_url);
  if (sourceKey) updateJob(db, jobId, { source_key: sourceKey });
  report(5, 'Checking local VOD source cache…');

  if (fromStage !== 'ingest' && !resume && sourceKey) {
    const requestedHeight = SOURCE_QUALITY_HEIGHTS[currentJob.source_quality] || getConfig().media.ytdlpMaxHeight || 720;
    const reusable = findReusableSourceJob(db, sourceKey, jobId, { minHeight: requestedHeight });
    if (reusable?.source_path && fs.existsSync(reusable.source_path)) {
      const ext = path.extname(reusable.source_path) || '.mp4';
      const localCopy = path.join(jobDir, `source${ext}`);
      linkOrCopyFile(reusable.source_path, localCopy);
      try {
        report(55, 'Validating cached VOD copy continuity…');
        const meta = await probeMedia(localCopy, { onChild: registerChild });
        if (meta.hasAudio) {
          await verifyMediaContinuity(localCopy, meta.durationSec, {
            baseStartTime: meta.startTime || 0,
            onChild: registerChild,
            onProgress: (done, total) => report(55 + Math.round((done / total) * 40), `Validating cached media (${done}/${total})…`),
          });
          copyCachedJobArtifacts(path.join(jobsDir, reusable.id), jobDir, ['source_signals.json']);
          updateJob(db, jobId, {
            source_key: sourceKey,
            source_path: localCopy,
            duration_sec: meta.durationSec,
            video_width: meta.width,
            video_height: meta.height,
          });
          return `Reused cached VOD media from job ${reusable.id.slice(0, 8)} (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s).`;
        }
      } catch {
        // Cached source failed continuity validation; remove copy and download cleanly.
        removeFileSafeSync(localCopy);
      }
    }
  }

  const srcSigPath = path.join(jobDir, 'source_signals.json');
  let ytSignals = readJsonSafe(srcSigPath, { heatmap: [], chapters: [] });

  let existingSource = resume ? findCompletedSourceFile(jobDir, sourcePath) : null;
  if (existingSource) {
    try {
      const m = await probeMedia(existingSource, { onChild: registerChild });
      if (m.hasAudio && m.durationSec > 0) sourcePath = existingSource;
      else existingSource = null;
    } catch { existingSource = null; }
  }

  if (!existingSource) {
    if (act?.pauseRequested || act?.cancelled) throw new Error('Paused by user');
    const { ytdlp, ffmpeg } = resolveBinaries();
    if (!ytdlp) throw new Error('yt-dlp binary not found on this machine.');

    const { ytdlpIdleTimeoutMs, ytdlpMaxFilesizeMb, ytdlpMaxHeight } = getConfig().media;
    const maxHeight = SOURCE_QUALITY_HEIGHTS[currentJob.source_quality] || ytdlpMaxHeight || 1080;
    const ytdlpCacheDir = path.join(getConfig().server.dataDir, '.ytdlp-cache');
    const jsRuntimeArgs = [
      ...(process.execPath ? ['--js-runtimes', `node:${process.execPath}`, '--remote-components', 'ejs:github'] : []),
      '--cache-dir', ytdlpCacheDir,
    ];

    report(10, 'Probing VOD stream formats & chapters via yt-dlp…');
    const metaRes = await runProcess(ytdlp, [
      ...jsRuntimeArgs, '--dump-single-json', '--no-playlist', '--no-warnings', currentJob.stream_url,
    ], { onChild: registerChild, idleTimeoutMs: ytdlpIdleTimeoutMs });
    if (metaRes.code !== 0) {
      throw new Error(`yt-dlp metadata probe failed: ${(metaRes.stderr || metaRes.stdout).trim().slice(-400)}`);
    }
    let info = {};
    try { info = JSON.parse(metaRes.stdout); } catch {}
    if (info.is_live) {
      throw new Error('Source is currently a live stream. ClipSmith processes finished VODs/recordings; wait until the stream ends or use a local video file.');
    }

    ytSignals = extractYtdlpSignals(info);
    if (ytSignals.heatmap.length > 0 || ytSignals.chapters.length > 0) {
      try { fs.writeFileSync(srcSigPath, JSON.stringify(ytSignals)); } catch {}
    }

    const expectedBytes = Number(info.filesize_approx || info.filesize || 0);
    const freeBytes = getDiskFreeBytes(jobDir);
    if (expectedBytes > 0) {
      if (freeBytes > 0 && freeBytes < expectedBytes * 1.2) {
        throw new Error(`Not enough free disk space (needs ~${(expectedBytes / 1e9).toFixed(1)} GB, ${(freeBytes / 1e9).toFixed(1)} GB free).`);
      }
    }
    const hasPart = fs.existsSync(jobDir) && fs.readdirSync(jobDir).some(f => f.startsWith('source') && f.includes('.part'));
  const diskNote = freeBytes > 0 ? ` · ${formatBytes(freeBytes)} free disk` : '';
  report(hasPart ? 18 : 16, `${hasPart ? `Resuming ${maxHeight}p VOD download from saved .part data…` : `Downloading continuous ${maxHeight}p VOD stream…`}${diskNote}`);
  const dlArgs = buildYtdlpDownloadArgs({ url: currentJob.stream_url, jobDir, maxHeight, maxFilesizeMb: ytdlpMaxFilesizeMb, jsRuntimeArgs, ffmpeg });
  let lastReportAt = 0;
  const parseDlProgress = createYtdlpProgressParser((pct, note) => {
    const free = getDiskFreeBytes(jobDir);
    report(pct, `${note}${free > 0 ? ` · ${formatBytes(free)} free disk` : ''}`);
  });
  const parseMetaLog = chunk => {
    if (Date.now() - lastReportAt < 500) return;
    if (/Solving JS challenges|Downloading webpage/i.test(chunk)) { lastReportAt = Date.now(); report(11, 'Solving YouTube challenge & fetching stream formats…'); }
  };
  const dlRes = await runProcess(ytdlp, dlArgs, {
    onChild: registerChild, env: { PYTHONUNBUFFERED: '1' }, idleTimeoutMs: ytdlpIdleTimeoutMs,
    onStdout: chunk => { parseDlProgress(chunk); parseMetaLog(chunk); },
    onStderr: chunk => { parseDlProgress(chunk); parseMetaLog(chunk); },
  });
  if (dlRes.code !== 0) throw new Error(`yt-dlp download failed: ${(dlRes.stderr || dlRes.stdout).trim().slice(-400)}`);
  cleanPartialSourceFiles(jobDir);
  const printedPath = dlRes.stdout.split(/\r?\n/).map(s => s.trim()).reverse().find(l => l && fs.existsSync(l));
  if (printedPath) {
    sourcePath = printedPath;
  } else {
    const candidates = fs.readdirSync(jobDir)
      .filter(f => f.startsWith('source.') && !f.includes('.part') && !f.endsWith('.ytdl'))
      .map(f => ({ f, m: fs.statSync(path.join(jobDir, f)).mtimeMs })).sort((a, b) => b.m - a.m);
    if (!candidates[0]) throw new Error('yt-dlp finished without producing a source media file.');
    sourcePath = path.join(jobDir, candidates[0].f);
  }
  }

  report(90, 'Verifying stream continuity & audio/video alignment…');
  const meta = await probeMedia(sourcePath, { onChild: registerChild });
  if (!meta.hasAudio) throw new Error('Downloaded video has no audio stream.');
  const verifyStartAt = Date.now();
  await verifyMediaContinuity(sourcePath, meta.durationSec, {
    baseStartTime: meta.startTime || 0,
    onChild: registerChild,
    onProgress: (done, total, checkpointSec) => {
      const elapsedSec = Math.max(0.2, (Date.now() - verifyStartAt) / 1000);
      const eta = done < total ? formatEta(((total - done) / done) * elapsedSec) : '0s';
      report(90 + Math.round((done / total) * 8), `Verifying sync ${done}/${total} (@ ${formatEta(checkpointSec)}) · ETA ${eta}`);
    },
  });

  updateJob(db, jobId, {
    source_path: sourcePath,
    duration_sec: meta.durationSec,
    video_width: meta.width,
    video_height: meta.height,
  });
  const heatNote = ytSignals.heatmap.length > 0 ? `, heatmap=${ytSignals.heatmap.length} pts` : '';
  return `Acquired VOD via yt-dlp (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s${heatNote}).`;
}
