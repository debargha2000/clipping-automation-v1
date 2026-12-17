import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../../config.js';
import { findReusableSourceJob, getJobBundle, updateJob } from '../../db/repositories.js';
import { canonicalizeStreamUrl, computeFileSha256, linkOrCopyFile } from '../../infra/fs-cache.js';
import { readJsonSafe, removeFileSafeSync, renameWithRetrySync, runProcess } from '../../infra/process.js';
import { assertPublicSourceUrl } from '../../infra/url-guard.js';
import { resolveBinaries } from '../../paths.js';
import { probeMedia } from '../media.js';
import { formatEta } from '../progress.js';
import { verifyMediaContinuity } from '../seek-guard.js';
import { copyCachedJobArtifacts } from './signal-cache.js';
import {
  buildYtdlpDownloadArgs,
  buildYtdlpFormat,
  downloadVodWithRecovery,
  findCompletedSourceFile,
} from './ingest-download.js';

export { buildYtdlpDownloadArgs, buildYtdlpFormat };

const SOURCE_QUALITY_HEIGHTS = { '360': 360, '480': 480, '720': 720, '1080': 1080 };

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
    const acquired = await downloadVodWithRecovery({
      ytdlp, ffmpeg, streamUrl: currentJob.stream_url, jobDir, srcSigPath,
      maxHeight, maxFilesizeMb: ytdlpMaxFilesizeMb, idleTimeoutMs: ytdlpIdleTimeoutMs,
      jsRuntimeArgs, act, registerChild, report,
      allowPrivateUrls: getConfig().server.allowPrivateUrls,
    });
    sourcePath = acquired.sourcePath;
    ytSignals = acquired.ytSignals;
  }

  report(90, 'Verifying stream continuity & audio/video alignment…');
  const meta = await probeMedia(sourcePath, { onChild: registerChild });
  if (!meta.hasAudio) throw new Error('Downloaded video has no audio stream.');
  const { ffmpeg: ffmpegBin } = resolveBinaries();
  const wavDest = path.join(jobDir, 'audio.wav');
  const wavTmp = wavDest + '.tmp.wav';
  const preExtractWav = getConfig().media.parallelIngestWhisper && ffmpegBin && !fs.existsSync(wavDest)
    ? runProcess(ffmpegBin, ['-y', '-threads', '0', '-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavTmp], { onChild: registerChild })
        .then(r => { if (r.code === 0 && fs.existsSync(wavTmp)) renameWithRetrySync(wavTmp, wavDest); else removeFileSafeSync(wavTmp); })
        .catch(() => removeFileSafeSync(wavTmp))
    : Promise.resolve();
  const verifyStartAt = Date.now();
  await Promise.all([
    verifyMediaContinuity(sourcePath, meta.durationSec, {
      baseStartTime: meta.startTime || 0,
      onChild: registerChild,
      onProgress: (done, total, checkpointSec) => {
        const elapsedSec = Math.max(0.2, (Date.now() - verifyStartAt) / 1000);
        const eta = done < total ? formatEta(((total - done) / done) * elapsedSec) : '0s';
        report(90 + Math.round((done / total) * 8), `Verifying sync ${done}/${total} (@ ${formatEta(checkpointSec)}) · ETA ${eta}`);
      },
    }),
    preExtractWav,
  ]);

  updateJob(db, jobId, {
    source_path: sourcePath,
    duration_sec: meta.durationSec,
    video_width: meta.width,
    video_height: meta.height,
  });
  const heatNote = ytSignals.heatmap.length > 0 ? `, heatmap=${ytSignals.heatmap.length} pts` : '';
  return `Acquired VOD via yt-dlp (${meta.width}x${meta.height}, ${meta.durationSec.toFixed(1)}s${heatNote}).`;
}
