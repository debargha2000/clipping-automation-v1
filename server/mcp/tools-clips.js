import fs from 'node:fs';
import { getConfig } from '../config.js';
import { withTransaction } from '../db/connection.js';
import {
  getClipById, getJobBundle, insertPublishTargetsBatch, listClips, listSocialAccounts,
} from '../db/repositories.js';
import { recordClipFeedbackAndLearn } from '../hermes/memory.js';
import { buildExcerptForWindow, fmtTime } from '../hermes/transcript.js';
import { prepareClipSubtitles } from '../pipeline/media.js';
import { processDuePublishTargets } from '../social/queue.js';
import { computeClipRevisionHash, hashNormalizedText, resolveSafePrivacy } from '../social/templates.js';

export const CLIP_TOOL_DEFS = [
  {
    name: 'list_clips',
    description: 'List candidate clips for a job with optional status or minimum score filtering.',
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
        min_score: { type: 'number' },
        speaker: { type: 'string' },
      },
    },
  },
  {
    name: 'update_clip',
    description: 'Approve/reject a clip or update its hook, caption, thumbnail concept, or manual framing focus.',
    inputSchema: {
      type: 'object',
      required: ['clip_id'],
      properties: {
        clip_id: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
        hook: { type: 'string' },
        caption: { type: 'string' },
        thumbnail_concept: { type: 'string' },
        framing_x: { type: ['number', 'null'] },
      },
    },
  },
  {
    name: 'recut_clip',
    description: 'Adjust clip start_sec and end_sec boundaries, rebuild subtitles, and mark stale render for re-render.',
    inputSchema: {
      type: 'object',
      required: ['clip_id', 'start_sec', 'end_sec'],
      properties: {
        clip_id: { type: 'string' },
        start_sec: { type: 'number' },
        end_sec: { type: 'number' },
      },
    },
  },
  {
    name: 'add_subtitles',
    description: 'Regenerate ASS & SRT subtitles for a clip or whole job using the requested caption style.',
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string' },
        clip_id: { type: 'string' },
        subtitle_style: { type: 'string', default: 'karaoke' },
        show_hook_banner: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'render_clip',
    description: 'Queue or run 9:16 portrait rendering for a specific clip.',
    inputSchema: {
      type: 'object',
      required: ['clip_id'],
      properties: {
        clip_id: { type: 'string' },
        wait: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'list_accounts',
    description: 'List connected social publishing accounts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'publish_clip',
    description: 'Queue a rendered clip to a connected social account respecting safety privacy locks.',
    inputSchema: {
      type: 'object',
      required: ['clip_id', 'account_id'],
      properties: {
        clip_id: { type: 'string' },
        account_id: { type: 'string' },
        caption: { type: 'string' },
        scheduled_at: { type: 'string' },
        privacy: { type: 'string' },
        allow_public: { type: 'boolean', default: false },
      },
    },
  },
];

export async function executeClipTool(name, args = {}, { db, coordinator, disableWorker = false }) {
  if (name === 'list_clips') {
    let clips = listClips(db, String(args.job_id || ''));
    if (args.status) clips = clips.filter(c => c.status === args.status);
    if (Number.isFinite(Number(args.min_score))) clips = clips.filter(c => Number(c.score) >= Number(args.min_score));
    if (args.speaker) {
      const segs = db.prepare('SELECT start_sec, end_sec FROM transcript_segments WHERE job_id = ? AND speaker = ?').all(String(args.job_id || ''), String(args.speaker));
      clips = clips.filter(c => segs.some(s => Number(s.end_sec) > Number(c.start_sec) && Number(s.start_sec) < Number(c.end_sec)));
    }
    return { clips };
  }

  if (name === 'update_clip') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip) throw new Error(`Clip not found: ${args.clip_id}`);
    const nextHook = args.hook !== undefined ? String(args.hook).trim() : clip.hook;
    const nextCaption = args.caption !== undefined ? String(args.caption) : clip.caption;
    const nextStatus = args.status !== undefined ? String(args.status) : clip.status;
    const nextThumb = args.thumbnail_concept !== undefined ? String(args.thumbnail_concept) : clip.thumbnail_concept;
    const nextFraming = args.framing_x !== undefined ? args.framing_x : clip.framing_x ?? null;
    const inv = ((args.hook !== undefined && nextHook !== clip.hook) || (args.framing_x !== undefined && nextFraming !== (clip.framing_x ?? null))) && clip.render_status === 'rendered' ? 1 : 0;
    withTransaction(db, () => {
      db.prepare(`
        UPDATE clips SET hook = ?, caption = ?, status = ?, thumbnail_concept = ?, framing_x = ?,
          render_status = CASE WHEN ? THEN 'not_rendered' ELSE render_status END,
          render_path = CASE WHEN ? THEN NULL ELSE render_path END,
          render_url = CASE WHEN ? THEN NULL ELSE render_url END
        WHERE id = ?
      `).run(nextHook, nextCaption, nextStatus, nextThumb, nextFraming, inv, inv, inv, clip.id);
      if (args.status && args.status !== clip.status && (args.status === 'approved' || args.status === 'rejected')) {
        recordClipFeedbackAndLearn(db, { ...clip, hook: nextHook }, { decision: args.status, notes: 'MCP review update' });
      }
    });
    return { clip: getClipById(db, clip.id) };
  }

  if (name === 'recut_clip') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip) throw new Error(`Clip not found: ${args.clip_id}`);
    const s = Number(args.start_sec);
    const e = Number(args.end_sec);
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e - s < 2 || e - s > 60) {
      throw new Error('Recut window must span 2s..60s with start_sec >= 0.');
    }
    const bundle = getJobBundle(db, clip.job_id, { includeRuns: false });
    const maxDur = Number(bundle?.job?.duration_sec || 0);
    if (maxDur > 0 && e > maxDur + 0.25) throw new Error(`end_sec (${e}) exceeds source duration (${maxDur})`);
    const excerpt = buildExcerptForWindow(bundle?.transcript || [], s, e);
    db.prepare(`
      UPDATE clips SET start_sec = ?, end_sec = ?, duration_sec = ?, start_label = ?, end_label = ?, excerpt = ?,
        render_status = 'not_rendered', render_path = NULL, render_url = NULL, render_checksum = NULL
      WHERE id = ?
    `).run(Number(s.toFixed(2)), Number(e.toFixed(2)), Number((e - s).toFixed(2)), fmtTime(s), fmtTime(e), excerpt, clip.id);
    const updated = getClipById(db, clip.id);
    if (updated && bundle) prepareClipSubtitles(db, clip.job_id, [updated], bundle.transcript, { subtitleStyle: bundle.job.subtitle_style || 'karaoke' });
    return { clip: getClipById(db, clip.id) };
  }

  if (name === 'add_subtitles') {
    const bundle = getJobBundle(db, String(args.job_id || ''), { includeRuns: false });
    if (!bundle) throw new Error(`Job not found: ${args.job_id}`);
    const targets = args.clip_id ? bundle.clips.filter(c => c.id === args.clip_id) : bundle.clips;
    if (targets.length === 0) throw new Error('No matching clips found.');
    const generated = prepareClipSubtitles(db, bundle.job.id, targets, bundle.transcript, {
      subtitleStyle: args.subtitle_style || bundle.job.subtitle_style || 'karaoke',
      showHookBanner: args.show_hook_banner !== false,
    });
    return { job_id: bundle.job.id, generated };
  }

  if (name === 'render_clip') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip) throw new Error(`Clip not found: ${args.clip_id}`);
    const bundle = getJobBundle(db, clip.job_id, { includeTranscript: false, includeRuns: false });
    if (!bundle?.job?.source_path || !fs.existsSync(bundle.job.source_path)) throw new Error('Original source video missing.');
    const p = coordinator.queueBackgroundClipRenders(clip.job_id, [clip.id]);
    if (args.wait === true) await p;
    return { clip: getClipById(db, clip.id), queued: args.wait !== true };
  }

  if (name === 'list_accounts') {
    return { accounts: listSocialAccounts(db) };
  }

  if (name === 'publish_clip') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip || clip.render_status !== 'rendered' || !clip.render_path) throw new Error('Clip must be rendered before publishing.');
    const acct = listSocialAccounts(db).find(a => a.id === args.account_id);
    if (!acct || acct.status !== 'active') throw new Error(`Active account not found: ${args.account_id}`);
    const cfg = getConfig().social;
    const allowPublic = args.allow_public === true && !cfg.privacyLock;
    const caption = String(args.caption || clip.caption || clip.hook || '').trim().slice(0, 5000);
    const privacy = resolveSafePrivacy({
      platform: acct.platform,
      requestedPrivacy: args.privacy || acct.template?.privacy,
      capabilities: acct.capabilities,
      privacyLock: cfg.privacyLock,
      allowPublic,
    });
    const created = insertPublishTargetsBatch(db, [{
      job_id: clip.job_id,
      clip_id: clip.id,
      account_id: acct.id,
      platform: acct.platform,
      priority_tier: 2,
      rendered_title: String(clip.hook || '').slice(0, 150),
      rendered_caption: caption,
      caption_hash: hashNormalizedText(caption),
      clip_revision_hash: computeClipRevisionHash(clip),
      scheduled_at: args.scheduled_at || new Date().toISOString(),
      options: { privacy },
    }]);
    if (!disableWorker && cfg.enabled) void processDuePublishTargets(db);
    return { target: created[0] };
  }

  return null;
}
