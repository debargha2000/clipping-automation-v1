import fs from 'node:fs';
import path from 'node:path';
import { probeMedia } from './probe.js';
import {
  archiveRemovedClipFiles,
  countDirFiles,
  getDiskFreeBytes,
  moveFileToArchiveSync,
  parseClipArtifactFilename,
  safeStat,
  sumDirBytes,
} from './reconcile-fs.js';

export { archiveRemovedClipFiles, parseClipArtifactFilename };

function scanJobMediaBuckets(jobDir, clips) {
  const clipById = new Map(clips.map(c => [c.id, c]));
  const activeRenderPaths = new Set();
  const missingRendered = [];
  let renderedMp4Bytes = 0;

  for (const c of clips) {
    if (c.render_status !== 'rendered') continue;
    const st = c.render_path ? safeStat(c.render_path) : null;
    if (!st || !st.isFile() || st.size === 0) {
      missingRendered.push({ clipId: c.id, renderPath: c.render_path || null, reason: !st ? 'missing' : 'zero_byte' });
    } else {
      activeRenderPaths.add(path.resolve(c.render_path));
      renderedMp4Bytes += st.size;
    }
  }

  const clipsDir = path.join(jobDir, 'clips');
  const subsDir = path.join(jobDir, 'subs');
  const adoptableMap = new Map();
  const orphanMp4s = [];
  const orphanSubs = [];
  let mp4Count = 0;
  let assCount = 0;
  let srtCount = 0;
  let zeroByteFiles = 0;
  let orphanMp4Bytes = 0;
  let subsBytes = 0;
  let orphanSubBytes = 0;

  if (fs.existsSync(clipsDir)) {
    for (const name of fs.readdirSync(clipsDir)) {
      const p = path.join(clipsDir, name);
      const st = safeStat(p);
      if (!st?.isFile()) continue;
      if (st.size === 0) zeroByteFiles++;
      const parsed = parseClipArtifactFilename(name);
      if (parsed?.ext === 'mp4' && !parsed.isTemp) mp4Count++;
      const clipRow = parsed ? clipById.get(parsed.clipId) : null;
      if (!clipRow || parsed?.isTemp) {
        orphanMp4s.push({ clipId: parsed?.clipId || null, file: name, path: p, bytes: st.size, isTemp: Boolean(parsed?.isTemp) });
        orphanMp4Bytes += st.size;
        continue;
      }
      if (clipRow.render_status === 'rendered' && activeRenderPaths.has(path.resolve(p))) continue;
      if (clipRow.render_status === 'rendered' || st.size === 0) {
        orphanMp4s.push({ clipId: clipRow.id, file: name, path: p, bytes: st.size, duplicate: st.size > 0, zeroByte: st.size === 0 });
        orphanMp4Bytes += st.size;
        continue;
      }
      const prev = adoptableMap.get(clipRow.id);
      if (!prev || st.mtimeMs > prev.mtimeMs) {
        if (prev) {
          orphanMp4s.push({ clipId: clipRow.id, file: prev.file, path: prev.path, bytes: prev.bytes, duplicate: true });
          orphanMp4Bytes += prev.bytes;
        }
        adoptableMap.set(clipRow.id, { clipId: clipRow.id, file: name, path: p, bytes: st.size, mtimeMs: st.mtimeMs });
      } else {
        orphanMp4s.push({ clipId: clipRow.id, file: name, path: p, bytes: st.size, duplicate: true });
        orphanMp4Bytes += st.size;
      }
    }
  }

  if (fs.existsSync(subsDir)) {
    for (const name of fs.readdirSync(subsDir)) {
      const p = path.join(subsDir, name);
      const st = safeStat(p);
      if (!st?.isFile()) continue;
      if (st.size === 0) zeroByteFiles++;
      subsBytes += st.size;
      const parsed = parseClipArtifactFilename(name);
      if (parsed?.ext === 'ass') assCount++;
      else if (parsed?.ext === 'srt') srtCount++;
      if (!parsed || !clipById.has(parsed.clipId)) {
        orphanSubs.push({ clipId: parsed?.clipId || null, file: name, path: p, bytes: st.size, bucket: 'subs' });
        orphanSubBytes += st.size;
      }
    }
  }

  return {
    diskCounts: { mp4Count, assCount, srtCount, zeroByteFiles, archivedFiles: countDirFiles(path.join(jobDir, '.archive')) },
    drift: { adoptable: [...adoptableMap.values()], missingRendered, orphanMp4s, orphanSubs },
    bytes: { renderedMp4Bytes, orphanMp4Bytes, subsBytes, orphanSubBytes, archiveBytes: sumDirBytes(path.join(jobDir, '.archive')) },
  };
}

export function auditJobStorageAndDrift(db, jobId, { jobsDir } = {}) {
  const job = db.prepare('SELECT id, title, status, current_stage, source_path, duration_sec FROM jobs WHERE id = ?').get(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);

  const clips = db.prepare('SELECT id, status, render_status, render_path, render_url, subtitle_path, error_message FROM clips WHERE job_id = ?').all(jobId);
  const dbCounts = { total: clips.length, rendered: 0, not_rendered: 0, failed: 0, rendering: 0, approved: 0, rejected: 0, pending: 0 };
  for (const c of clips) {
    if (c.render_status in dbCounts) dbCounts[c.render_status]++;
    if (c.status in dbCounts) dbCounts[c.status]++;
  }

  const jobDir = path.join(jobsDir, jobId);
  const { diskCounts, drift, bytes } = scanJobMediaBuckets(jobDir, clips);
  const srcStat = job.source_path ? safeStat(job.source_path) : null;
  const sourceBytes = srcStat?.isFile() ? srcStat.size : 0;
  const sourceInsideJobDir = Boolean(job.source_path && path.resolve(job.source_path).startsWith(path.resolve(jobDir) + path.sep));
  const totalJobDirBytes = sumDirBytes(jobDir);
  const otherJobBytes = Math.max(
    0,
    totalJobDirBytes - (bytes.renderedMp4Bytes + bytes.orphanMp4Bytes + bytes.subsBytes + bytes.archiveBytes + (sourceInsideJobDir ? sourceBytes : 0))
  );

  return {
    jobId: job.id,
    title: job.title,
    status: job.status,
    stage: job.current_stage,
    durationSec: Math.round(Number(job.duration_sec || 0)),
    sourcePath: job.source_path || null,
    sourceExists: Boolean(srcStat?.isFile()),
    sourceInsideJobDir,
    dbCounts,
    diskCounts,
    drift,
    storageBytes: { sourceBytes, ...bytes, otherJobBytes, totalJobDirBytes },
  };
}

export async function reconcileJobStorage(
  db,
  jobId,
  { jobsDir, apply = true, adopt = true, archiveOrphans = true, repairMissing = true, purgeArchive = false, verifyMedia = probeMedia } = {}
) {
  const before = auditJobStorageAndDrift(db, jobId, { jobsDir });
  if (!apply) {
    return { apply: false, before, after: before, adopted: [], archived: [], repaired: [], skippedAdopt: [], purgedArchiveFiles: 0, archiveDir: null };
  }

  const jobDir = path.join(jobsDir, jobId);
  const archiveDir = path.join(jobDir, '.archive', `${new Date().toISOString().replace(/[:.]/g, '-')}-reconcile`);
  const adopted = [];
  const skippedAdopt = [];
  const repaired = [];
  const archived = [];
  let purgedArchiveFiles = 0;

  if (adopt) {
    const updAdopt = db.prepare(`UPDATE clips SET render_status = 'rendered', render_path = ?, render_url = ?, error_message = NULL WHERE id = ?`);
    for (const item of before.drift.adoptable) {
      try {
        const meta = await verifyMedia(item.path);
        if (Number(meta?.durationSec || 0) < 0.8 || Number(meta?.width || 0) <= 0 || Number(meta?.height || 0) <= 0 || meta?.hasAudio === false) {
          throw new Error('Invalid or silent MP4 metadata');
        }
        const url = `/media/jobs/${jobId}/clips/${encodeURIComponent(item.file)}?v=${Date.now()}`;
        updAdopt.run(item.path, url, item.clipId);
        adopted.push({ clipId: item.clipId, path: item.path, durationSec: meta.durationSec });
      } catch (err) {
        skippedAdopt.push({ clipId: item.clipId, path: item.path, reason: err?.message || 'Verification failed' });
        if (archiveOrphans && moveFileToArchiveSync(item.path, path.join(archiveDir, 'clips', item.file))) {
          archived.push({ bucket: 'clips', file: item.file, archivedPath: path.join(archiveDir, 'clips', item.file) });
        }
      }
    }
  }

  if (repairMissing && before.drift.missingRendered.length > 0) {
    const updMissing = db.prepare(`UPDATE clips SET render_status = 'failed', render_path = NULL, render_url = NULL, error_message = ? WHERE id = ?`);
    for (const item of before.drift.missingRendered) {
      updMissing.run('Rendered MP4 missing or empty on disk; click Retry render.', item.clipId);
      repaired.push(item);
    }
  }

  if (archiveOrphans) {
    for (const item of before.drift.orphanMp4s) {
      const destPath = path.join(archiveDir, 'clips', item.file);
      if (moveFileToArchiveSync(item.path, destPath)) archived.push({ bucket: 'clips', file: item.file, archivedPath: destPath });
    }
    for (const item of before.drift.orphanSubs) {
      const destPath = path.join(archiveDir, 'subs', item.file);
      if (moveFileToArchiveSync(item.path, destPath)) archived.push({ bucket: 'subs', file: item.file, archivedPath: destPath });
    }
  }

  if (purgeArchive) {
    const archiveRoot = path.join(jobDir, '.archive');
    if (fs.existsSync(archiveRoot)) {
      purgedArchiveFiles = countDirFiles(archiveRoot);
      fs.rmSync(archiveRoot, { recursive: true, force: true });
    }
  }

  const after = auditJobStorageAndDrift(db, jobId, { jobsDir });
  return { apply: true, before, after, adopted, archived, repaired, skippedAdopt, purgedArchiveFiles, archiveDir: archived.length > 0 && !purgeArchive ? archiveDir : null };
}

export function auditAllJobsStorage(db, { jobsDir, dataDir = null } = {}) {
  const rows = db.prepare('SELECT id FROM jobs ORDER BY created_at DESC').all();
  const jobs = rows.map(r => auditJobStorageAndDrift(db, r.id, { jobsDir }));
  const totals = jobs.reduce((acc, j) => {
    acc.sourceBytes += j.storageBytes.sourceBytes;
    acc.renderedMp4Bytes += j.storageBytes.renderedMp4Bytes;
    acc.orphanMp4Bytes += j.storageBytes.orphanMp4Bytes;
    acc.archiveBytes += j.storageBytes.archiveBytes;
    acc.totalJobDirBytes += j.storageBytes.totalJobDirBytes;
    acc.adoptable += j.drift.adoptable.length;
    acc.missingRendered += j.drift.missingRendered.length;
    acc.orphanFiles += j.drift.orphanMp4s.length + j.drift.orphanSubs.length;
    return acc;
  }, { sourceBytes: 0, renderedMp4Bytes: 0, orphanMp4Bytes: 0, archiveBytes: 0, totalJobDirBytes: 0, adoptable: 0, missingRendered: 0, orphanFiles: 0 });
  return { jobs, totals, diskFreeBytes: getDiskFreeBytes(dataDir || jobsDir) };
}
