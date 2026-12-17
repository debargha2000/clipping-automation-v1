import fs from 'node:fs';
import path from 'node:path';
import { getDiskFreeBytes, readJsonSafe, removeFileSafeSync, runProcess, writeFileAtomicSync } from '../../infra/process.js';
import { createYtdlpProgressParser, formatBytes } from '../progress.js';
import { extractYtdlpSignals } from '../signals.js';
import { assertPublicSourceUrl } from '../../infra/url-guard.js';

export function buildYtdlpFormat(maxHeight = 1080) {
  const h = Math.max(360, Math.min(2160, Number(maxHeight) || 1080));
  return (
    `bv*[height<=${h}][protocol!*=m3u8][vcodec^=avc]+ba[protocol!*=m3u8][acodec^=mp4a]/` +
    `bv*[height<=${h}][protocol!*=m3u8][ext=webm]+ba[protocol!*=m3u8][ext=webm]/` +
    `bv*[height<=${h}][protocol!*=m3u8]+ba[protocol!*=m3u8]/` +
    `bv*[height<=${h}]+ba/b[height<=${h}]/b`
  );
}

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

export function findCompletedSourceFile(jobDir, recordedPath = null) {
  if (recordedPath && fs.existsSync(recordedPath)) return recordedPath;
  try {
    const hit = fs.readdirSync(jobDir).find(f => /^source\.(mp4|webm|mkv)$/i.test(f));
    return hit ? path.join(jobDir, hit) : null;
  } catch {
    return null;
  }
}

function isTransientDownloadFailure(message) {
  return /idle timeout|timed out|etimedout|econnreset|econnrefused|enotfound|eai_again|temporarily unavailable|http error 5\d\d|connection reset|socket hang up/i.test(String(message || ''));
}

export function reconcilePartialDownloadFormat(jobDir, meta) {
  const metaPath = path.join(jobDir, 'source_dl_meta.json');
  const hasPart = fs.existsSync(jobDir) && fs.readdirSync(jobDir).some(f => f.startsWith('source') && f.includes('.part'));
  const prev = readJsonSafe(metaPath, null);
  let clearedMismatch = false;
  if (hasPart && prev) {
    const urlChanged = prev.streamUrl && meta.streamUrl && prev.streamUrl !== meta.streamUrl;
    const heightChanged = prev.maxHeight != null && meta.maxHeight != null && Number(prev.maxHeight) !== Number(meta.maxHeight);
    const fmtChanged = prev.formatId && meta.formatId && prev.formatId !== meta.formatId;
    if (urlChanged || heightChanged || fmtChanged) {
      cleanPartialSourceFiles(jobDir);
      clearedMismatch = true;
    }
  }
  try { writeFileAtomicSync(metaPath, JSON.stringify(meta)); } catch {}
  return { hasPart: hasPart && !clearedMismatch, clearedMismatch };
}

export async function downloadVodWithRecovery({
  ytdlp, ffmpeg, streamUrl, jobDir, srcSigPath, maxHeight, maxFilesizeMb, idleTimeoutMs, jsRuntimeArgs, act, registerChild, report,
  allowPrivateUrls = false, runCmd = runProcess, retryWaitMs = 4000,
}) {
  const maxAttempts = 3;
  let info = {};
  let ytSignals = readJsonSafe(srcSigPath, { heatmap: [], chapters: [] });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (act?.pauseRequested || act?.cancelled) throw new Error('Paused by user');
    try {
      report(10, attempt > 1 ? `Waiting for network — probing stream (attempt ${attempt}/${maxAttempts})…` : 'Probing VOD stream formats & chapters via yt-dlp…');
      const metaRes = await runCmd(ytdlp, [
        ...jsRuntimeArgs, '--dump-single-json', '--no-playlist', '--no-warnings', streamUrl,
      ], { onChild: registerChild, idleTimeoutMs });
      if (metaRes.code !== 0) throw new Error(`yt-dlp metadata probe failed: ${(metaRes.stderr || metaRes.stdout).trim().slice(-400)}`);
      try { info = JSON.parse(metaRes.stdout); } catch {}
      break;
    } catch (err) {
      const msg = err?.message || String(err);
      if (act?.cancelled || act?.pauseRequested || !isTransientDownloadFailure(msg)) throw err;
      if (attempt >= maxAttempts) {
        if (act) act.pauseRequested = true;
        throw new Error('Waiting for network — stream probe stalled cleanly; click Play to resume.');
      }
      await new Promise(r => setTimeout(r, retryWaitMs));
    }
  }

  if (info.is_live) {
    throw new Error('Source is currently a live stream. ClipSmith processes finished VODs/recordings; wait until the stream ends or use a local video file.');
  }
  const resolvedUrls = [
    info.webpage_url,
    info.url,
    ...(Array.isArray(info.requested_downloads) ? info.requested_downloads.map(d => d?.url) : []),
    ...(Array.isArray(info.requested_formats) ? info.requested_formats.map(f => f?.url) : []),
  ].filter(Boolean);
  for (const resolvedUrl of resolvedUrls) {
    await assertPublicSourceUrl(resolvedUrl, { allowPrivate: allowPrivateUrls });
  }
  ytSignals = extractYtdlpSignals(info);
  if (ytSignals.heatmap.length > 0 || ytSignals.chapters.length > 0) {
    try { fs.writeFileSync(srcSigPath, JSON.stringify(ytSignals)); } catch {}
  }
  const expectedBytes = Number(info.filesize_approx || info.filesize || 0);
  const freeBytes = getDiskFreeBytes(jobDir);
  if (expectedBytes > 0 && freeBytes > 0 && freeBytes < expectedBytes * 1.2) {
    throw new Error(`Not enough free disk space (needs ~${(expectedBytes / 1e9).toFixed(1)} GB, ${(freeBytes / 1e9).toFixed(1)} GB free).`);
  }

  const { hasPart, clearedMismatch } = reconcilePartialDownloadFormat(jobDir, {
    streamUrl, maxHeight, formatId: info.format_id || null, expectedBytes: expectedBytes || null,
  });
  const dlArgs = buildYtdlpDownloadArgs({ url: streamUrl, jobDir, maxHeight, maxFilesizeMb, jsRuntimeArgs, ffmpeg });

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (act?.pauseRequested || act?.cancelled) throw new Error('Paused by user');
    if (attempt > 1 || resolvedUrls.length > 0) {
      await assertPublicSourceUrl(streamUrl, { allowPrivate: allowPrivateUrls });
    }
    const diskNote = getDiskFreeBytes(jobDir) > 0 ? ` · ${formatBytes(getDiskFreeBytes(jobDir))} free disk` : '';
    const prefix = attempt > 1 ? `Waiting for network — retrying download (${attempt}/${maxAttempts}, keeping .part)…`
      : clearedMismatch ? `Stream format changed — restarting ${maxHeight}p download…`
      : hasPart ? `Resuming ${maxHeight}p VOD download from saved .part data…`
      : `Downloading continuous ${maxHeight}p VOD stream…`;
    report(hasPart || attempt > 1 ? 18 : 16, `${prefix}${diskNote}`);

    let lastMetaAt = 0;
    const parseDl = createYtdlpProgressParser((pct, note) => {
      const free = getDiskFreeBytes(jobDir);
      report(pct, `${note}${free > 0 ? ` · ${formatBytes(free)} free disk` : ''}`);
    });
    const parseLog = chunk => {
      if (Date.now() - lastMetaAt < 500) return;
      if (/Solving JS challenges|Downloading webpage/i.test(chunk)) { lastMetaAt = Date.now(); report(11, 'Solving YouTube challenge & fetching stream formats…'); }
    };
    try {
      const dlRes = await runCmd(ytdlp, dlArgs, {
        onChild: registerChild, env: { PYTHONUNBUFFERED: '1' }, idleTimeoutMs,
        onStdout: c => { parseDl(c); parseLog(c); }, onStderr: c => { parseDl(c); parseLog(c); },
      });
      if (dlRes.code !== 0) throw new Error(`yt-dlp download failed: ${(dlRes.stderr || dlRes.stdout).trim().slice(-400)}`);
      cleanPartialSourceFiles(jobDir);
      removeFileSafeSync(path.join(jobDir, 'source_dl_meta.json'));
      const printed = dlRes.stdout.split(/\r?\n/).map(s => s.trim()).reverse().find(l => l && fs.existsSync(l));
      const candidates = !printed ? fs.readdirSync(jobDir).filter(f => f.startsWith('source.') && !f.includes('.part') && !f.endsWith('.ytdl'))
        .map(f => ({ f, m: fs.statSync(path.join(jobDir, f)).mtimeMs })).sort((a, b) => b.m - a.m) : [];
      const sourcePath = printed || (candidates[0] ? path.join(jobDir, candidates[0].f) : null);
      if (!sourcePath) throw new Error('yt-dlp finished without producing a source media file.');
      return { sourcePath, ytSignals };
    } catch (err) {
      const msg = err?.message || String(err);
      if (act?.cancelled || act?.pauseRequested || !isTransientDownloadFailure(msg)) throw err;
      if (attempt >= maxAttempts) {
        if (act) act.pauseRequested = true;
        throw new Error('Waiting for network — download stalled; saved partial .part data cleanly (click Play to resume)');
      }
      report(18, `Waiting for network — connection stalled, retrying cleanly (${attempt}/${maxAttempts})…`);
      await new Promise(r => setTimeout(r, retryWaitMs));
    }
  }
}
