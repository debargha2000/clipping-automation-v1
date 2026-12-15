import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDatabase,
  createJobRecord,
  insertPublishTargetsBatch,
  replaceClips,
  upsertPublishTemplate,
  upsertSocialAccount,
} from '../../server/db.js';
import { canDispatchTargetNow, computeAccountQuotaSnapshot, planBatchFanout, ptMidnightUtcIso } from '../../server/social/scheduler.js';

test('Rolling-window rate governor plans a 100-clip multi-account fleet day strictly within platform safety caps & spacing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-sched-'));
  const db = createDatabase(':memory:');
  try {
    const mp4 = path.join(tmpDir, 'rendered.mp4');
    fs.writeFileSync(mp4, Buffer.from('mp4-bytes'));

    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'Marathon Stream', target_count: 100 }).job;
    const rawClips = Array.from({ length: 100 }, (_, i) => ({
      start_sec: i * 30,
      end_sec: i * 30 + 20,
      duration_sec: 20,
      start_label: '0:00',
      end_label: '0:20',
      hook: `Moment #${i + 1}`,
      caption: `Clip caption #${i + 1}`,
      rationale: 'Peak reaction',
      tags: ['clutch_play'],
      score: 98 - Math.floor(i * 0.4),
      base_score: 90,
      feedback_boost: 0,
      render_status: 'rendered',
      render_path: mp4,
    }));
    const clips = replaceClips(db, job.id, rawClips);

    const fleet = [];
    for (let i = 0; i < 2; i++) fleet.push(upsertSocialAccount(db, { platform: 'youtube', external_id: `yt-${i}`, handle: `@yt${i}` }));
    for (let i = 0; i < 3; i++) fleet.push(upsertSocialAccount(db, { platform: 'instagram', external_id: `ig-${i}`, handle: `@ig${i}` }));
    for (let i = 0; i < 4; i++) fleet.push(upsertSocialAccount(db, { platform: 'facebook', external_id: `fb-${i}`, handle: `@fb${i}` }));
    for (let i = 0; i < 7; i++) fleet.push(upsertSocialAccount(db, { platform: 'tiktok', external_id: `tt-${i}`, handle: `@tt${i}` }));
    for (const a of fleet) upsertPublishTemplate(db, a.id, { min_spacing_sec: 3600 });

    const withTemplates = fleet.map(a => ({ ...a, template: { min_spacing_sec: 3600, active: true } }));
    const res = planBatchFanout(db, { job, clips, accounts: withTemplates, now: new Date('2026-12-13T12:00:00Z') });

    assert.ok(res.planned.length > 200, `Expected full multi-platform fan-out > 200 posts, got ${res.planned.length}`);
    assert.ok(res.skipped.some(s => s.reason.includes('safety cap')), 'Low-priority overflow beyond daily caps should be skipped safely');
    assert.ok(res.skipped.some(s => s.reason.includes('Instagram Reels are public-only')), 'Instagram must be skipped unless public consent is explicit and the privacy lock is disabled');
    const noneSelected = planBatchFanout(db, { job, clips, accounts: withTemplates, matrix: {}, now: new Date('2026-12-13T12:00:00Z') });
    assert.equal(noneSelected.planned.length, 0, 'An explicit empty selection matrix must never fan out to all rendered clips');

    const ytCount = res.planned.filter(p => p.platform === 'youtube').length;
    assert.ok(ytCount <= 90, `YouTube project total must stay <= 90 safety cap, got ${ytCount}`);

    for (const acc of fleet) {
      const accPosts = res.planned
        .filter(p => p.account_id === acc.id)
        .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
      const cap = acc.platform === 'instagram' ? 40 : acc.platform === 'facebook' ? 25 : acc.platform === 'tiktok' ? 12 : 90;
      assert.ok(accPosts.length <= cap, `${acc.platform} exceeded cap (${accPosts.length} > ${cap})`);
      for (let i = 1; i < accPosts.length; i++) {
        const dtSec = (Date.parse(accPosts[i].scheduled_at) - Date.parse(accPosts[i - 1].scheduled_at)) / 1000;
        assert.ok(dtSec >= 3000, `Account ${acc.handle} violated spacing (${dtSec}s)`);
      }
    }

    // Inserting 12 published TikTok targets fills creator 0's rolling 24h cap completely
    const tt0 = fleet.find(a => a.platform === 'tiktok');
    const created = insertPublishTargetsBatch(
      db,
      Array.from({ length: 12 }, (_, idx) => ({
        job_id: job.id,
        clip_id: clips[idx].id,
        account_id: tt0.id,
        platform: 'tiktok',
        rendered_title: `TT ${idx}`,
        rendered_caption: `Cap ${idx}`,
        caption_hash: `h-${idx}`,
      }))
    );
    for (const c of created) {
      db.prepare("UPDATE publish_targets SET status = 'published', published_at = ? WHERE id = ?").run(new Date().toISOString(), c.id);
    }
    const snap = computeAccountQuotaSnapshot(db, tt0);
    assert.equal(snap.used, 12);
    assert.equal(snap.remaining, 0);
    const [blockedTarget] = insertPublishTargetsBatch(db, [{
      job_id: job.id, clip_id: clips[12].id, account_id: tt0.id, platform: 'tiktok',
      rendered_title: 'TT queued', rendered_caption: 'Queued', caption_hash: 'queued-tt',
    }]);
    const blockedGate = canDispatchTargetNow(db, blockedTarget, tt0, new Date());
    assert.equal(blockedGate.ok, false);
    assert.ok(Date.parse(blockedGate.retryAt) > Date.now(), 'quota-blocked work must have a future retry time');

    const yt0 = fleet.find(a => a.platform === 'youtube');
    const yt1 = fleet.filter(a => a.platform === 'youtube')[1];
    upsertPublishTemplate(db, yt0.id, { daily_cap_override: 1, min_spacing_sec: 60 });
    const quotaNow = new Date();
    const [projectPublished] = insertPublishTargetsBatch(db, [{
      job_id: job.id, clip_id: clips[13].id, account_id: yt1.id, platform: 'youtube',
      rendered_title: 'YT published', rendered_caption: 'Quota', caption_hash: 'yt-project-quota',
    }]);
    db.prepare("UPDATE publish_targets SET status = 'published', published_at = ? WHERE id = ?").run(quotaNow.toISOString(), projectPublished.id);
    const [projectBlocked] = insertPublishTargetsBatch(db, [{
      job_id: job.id, clip_id: clips[14].id, account_id: yt0.id, platform: 'youtube',
      rendered_title: 'YT queued', rendered_caption: 'Queued', caption_hash: 'yt-project-blocked',
    }]);
    const projectGate = canDispatchTargetNow(db, projectBlocked, yt0, quotaNow);
    const nextPacificMidnight = ptMidnightUtcIso(new Date(Date.parse(ptMidnightUtcIso(quotaNow)) + 86_400_000));
    assert.equal(projectGate.retryAt, nextPacificMidnight, 'YouTube project upload caps reset at Pacific midnight, not 24 hours after the last upload');
    assert.match(ptMidnightUtcIso(), /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
