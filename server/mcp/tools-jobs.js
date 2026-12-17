import fs from 'node:fs';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { getConfig } from '../config.js';
import {
  createJobRecord, getJobBundle, listJobs, updateClipRenderState,
} from '../db/repositories.js';
import { assertPublicSourceUrl } from '../infra/url-guard.js';
import { enqueueJob } from '../pipeline/queue.js';
import { verifyStoredChecksum } from '../pipeline/rendered-output-check.js';
import { buildSrtPathFromAss } from '../subtitles.js';
import { safeSlug } from '../http/io.js';

export const JOB_TOOL_DEFS = [
  {
    name: 'process_video',
    description: 'Create and optionally start a ClipSmith clipping job from a public stream URL or local video file.',
    inputSchema: {
      type: 'object',
      properties: {
        source_type: { type: 'string', enum: ['url', 'file'], default: 'url' },
        stream_url: { type: 'string' },
        source_path: { type: 'string' },
        title: { type: 'string' },
        preset: { type: 'string', enum: ['gaming', 'podcast', 'irl', 'tutorial', 'sports'], default: 'gaming' },
        reframe_mode: { type: 'string', enum: ['dynamic_crop', 'center_crop', 'split_screen'], default: 'dynamic_crop' },
        discovery_mode: { type: 'string', enum: ['fixed', 'all_best', 'episodic'], default: 'all_best' },
        render_policy: { type: 'string', enum: ['top_n', 'on_demand', 'all'], default: 'top_n' },
        render_top_n: { type: 'integer', default: 6 },
        min_score: { type: 'integer', default: 55 },
        subtitle_style: { type: 'string', default: 'karaoke' },
        target_count: { type: 'integer', default: 6 },
        enqueue: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'get_job_status',
    description: 'Inspect job status, stage progress, errors, and rendered clip counts.',
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
      },
    },
  },
  {
    name: 'list_jobs',
    description: 'List recent ClipSmith jobs.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', default: 25 },
      },
    },
  },
  {
    name: 'export_job',
    description: 'Package integrity-verified rendered clips and SRT subtitles for a job into a ZIP archive.',
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
        scope: { type: 'string', enum: ['all', 'approved'], default: 'all' },
        out_path: { type: 'string' },
      },
    },
  },
];

export async function executeJobTool(name, args = {}, { db, dirs, disableWorker = false }) {
  if (name === 'list_jobs') {
    const limit = Math.max(1, Math.min(200, Number(args.limit) || 25));
    return { jobs: listJobs(db).slice(0, limit) };
  }

  if (name === 'get_job_status') {
    const bundle = getJobBundle(db, String(args.job_id || ''), { includeTranscript: false, includeRuns: false });
    if (!bundle) throw new Error(`Job not found: ${args.job_id}`);
    return {
      job: bundle.job,
      stages: bundle.stages,
      clips_count: bundle.clips.length,
      rendered_count: bundle.clips.filter(c => c.render_status === 'rendered').length,
      approved_count: bundle.clips.filter(c => c.status === 'approved').length,
    };
  }

  if (name === 'process_video') {
    const sourceType = args.source_type === 'file' || (!args.stream_url && args.source_path) ? 'file' : 'url';
    let sourcePath = null;
    let streamUrl = null;
    if (sourceType === 'url') {
      if (!args.stream_url) throw new Error('stream_url is required for source_type=url');
      await assertPublicSourceUrl(args.stream_url, { allowPrivate: getConfig().server.allowPrivateUrls });
      streamUrl = String(args.stream_url).trim();
    } else {
      if (!args.source_path) throw new Error('source_path is required for source_type=file');
      sourcePath = path.resolve(String(args.source_path));
      if (!fs.existsSync(sourcePath)) throw new Error(`Source file not found: ${sourcePath}`);
    }
    const { job } = createJobRecord(db, {
      source_type: sourceType,
      stream_url: streamUrl || '',
      source_path: sourcePath,
      title: String(args.title || (sourcePath ? path.basename(sourcePath) : streamUrl) || 'Untitled VOD').slice(0, 140),
      preset: args.preset || 'gaming',
      reframe_mode: args.reframe_mode || 'dynamic_crop',
      discovery_mode: args.discovery_mode || 'all_best',
      render_policy: args.render_policy || 'top_n',
      render_top_n: args.render_top_n ?? 6,
      min_score: args.min_score ?? 55,
      subtitle_style: args.subtitle_style || 'karaoke',
      target_count: args.target_count ?? 6,
    });
    const shouldQueue = args.enqueue !== false && !disableWorker;
    if (shouldQueue) enqueueJob(db, job.id);
    return { job_id: job.id, status: job.status, title: job.title, queued: shouldQueue };
  }

  if (name === 'export_job') {
    const bundle = getJobBundle(db, String(args.job_id || ''), { includeTranscript: false, includeRuns: false });
    if (!bundle) throw new Error(`Job not found: ${args.job_id}`);
    const scope = args.scope === 'approved' ? 'approved' : 'all';
    let rendered = bundle.clips.filter(c => c.render_status === 'rendered' && c.render_path && fs.existsSync(c.render_path));
    if (scope === 'approved') rendered = rendered.filter(c => c.status === 'approved');
    const verified = [];
    for (const clip of rendered) {
      const check = await verifyStoredChecksum(clip);
      if (check.ok) verified.push(clip);
      else updateClipRenderState(db, clip.id, { render_status: 'not_rendered', render_path: null, render_url: null, error_message: null });
    }
    if (verified.length === 0) throw new Error('No verified rendered clips available for export.');

    const jobDir = path.join(dirs.jobsDir, bundle.job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    const outPath = args.out_path
      ? path.resolve(String(args.out_path))
      : path.join(jobDir, `export_${scope}_${safeSlug(bundle.job.title, 'clips')}.zip`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    const manifest = { job_id: bundle.job.id, title: bundle.job.title, exported_at: new Date().toISOString(), clips: [] };
    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(outPath);
      const archive = new ZipArchive({ zlib: { level: 5 } });
      output.once('close', resolve);
      output.once('error', reject);
      archive.once('error', reject);
      archive.pipe(output);
      verified.forEach((clip, idx) => {
        const prefix = `${String(idx + 1).padStart(2, '0')}_${safeSlug(clip.hook, 'clip')}`;
        archive.file(clip.render_path, { name: `${prefix}.mp4` });
        const srt = buildSrtPathFromAss(clip.subtitle_path);
        if (srt && fs.existsSync(srt)) archive.file(srt, { name: `${prefix}.srt` });
        manifest.clips.push({ id: clip.id, file: `${prefix}.mp4`, score: clip.score, hook: clip.hook, start_sec: clip.start_sec, end_sec: clip.end_sec });
      });
      archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
      void archive.finalize();
    });
    return { path: outPath, clip_count: verified.length, manifest };
  }

  return null;
}
