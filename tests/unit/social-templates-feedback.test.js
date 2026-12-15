import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDatabase,
  createJobRecord,
  insertPublishTargetsBatch,
  replaceClips,
  upsertSocialAccount,
} from '../../server/db.js';
import { recordPublishTargetMetrics } from '../../server/social/feedback.js';
import { renderAccountVariant, resolveSafePrivacy } from '../../server/social/templates.js';

test('Caption templating guarantees non-duplicate variants, platform clamps, privacy lock, and Hermes memory updates', () => {
  const db = createDatabase(':memory:');
  try {
    const job = createJobRecord(db, { source_type: 'url', stream_url: 'https://example.com/v.mp4', title: 'Grand Finals', preset: 'gaming', target_count: 1 }).job;
    const [clip] = replaceClips(db, job.id, [{
      start_sec: 10, end_sec: 28, duration_sec: 18, start_label: '0:10', end_label: '0:28',
      hook: 'Unbelievable 1v4 Clutch', caption: '**Huge** comeback moment!', rationale: 'Peak', tags: ['clutch_play'],
      score: 94, base_score: 94, feedback_boost: 0, render_status: 'rendered',
    }]);

    const accts = ['youtube', 'instagram', 'facebook', 'tiktok'].map((platform, idx) =>
      upsertSocialAccount(db, { platform, external_id: `ext-${idx}`, handle: `@handle${idx}`, display_name: `Ch ${idx}` })
    );

    const hashes = new Set();
    for (const acct of accts) {
      const v = renderAccountVariant({
        clip, job, account: acct,
        template: { caption_template: '{hook}\n{caption}\n{hashtags}', title_template: '{hook}', hashtag_set: ['#gaming', '#clutch'] },
        existingHashes: hashes,
      });
      assert.ok(v.renderedTitle.length <= 100);
      if (acct.platform !== 'youtube') assert.ok(!v.renderedCaption.includes('**'), 'Non-YouTube platforms must strip Markdown bold');
    }
    assert.equal(hashes.size, 4, 'Every platform/account must get a distinct normalized caption hash');

    assert.equal(resolveSafePrivacy({ platform: 'youtube', requestedPrivacy: 'public', privacyLock: true, allowPublic: false }), 'unlisted');
    assert.equal(resolveSafePrivacy({ platform: 'tiktok', requestedPrivacy: 'PUBLIC_TO_EVERYONE', privacyLock: true, allowPublic: false }), 'SELF_ONLY');
    assert.equal(resolveSafePrivacy({ platform: 'youtube', requestedPrivacy: 'public', privacyLock: false, allowPublic: true }), 'public');
    const instagramCapabilities = { privacies: ['public'] };
    assert.throws(() => resolveSafePrivacy({
      platform: 'instagram', requestedPrivacy: 'private', capabilities: instagramCapabilities,
      privacyLock: true, allowPublic: false,
    }), /public-only.*explicit public consent/i);
    assert.throws(() => resolveSafePrivacy({
      platform: 'instagram', requestedPrivacy: 'private', capabilities: instagramCapabilities,
      privacyLock: false, allowPublic: false,
    }), /public-only.*explicit public consent/i);
    assert.equal(resolveSafePrivacy({
      platform: 'instagram', requestedPrivacy: 'public', capabilities: instagramCapabilities,
      privacyLock: false, allowPublic: true,
    }), 'public');
    const facebookCapabilities = { privacies: ['PUBLISHED', 'UNPUBLISHED'] };
    assert.equal(resolveSafePrivacy({
      platform: 'facebook', requestedPrivacy: 'PUBLISHED', capabilities: facebookCapabilities,
      privacyLock: false, allowPublic: false,
    }), 'UNPUBLISHED');
    assert.equal(resolveSafePrivacy({
      platform: 'facebook', requestedPrivacy: 'PUBLISHED', capabilities: facebookCapabilities,
      privacyLock: false, allowPublic: true,
    }), 'PUBLISHED');

    const [tYt, tIg] = insertPublishTargetsBatch(db, [
      { job_id: job.id, clip_id: clip.id, account_id: accts[0].id, platform: 'youtube', rendered_title: 'YT', rendered_caption: 'C1', caption_hash: 'hc1' },
      { job_id: job.id, clip_id: clip.id, account_id: accts[1].id, platform: 'instagram', rendered_title: 'IG', rendered_caption: 'C2', caption_hash: 'hc2' },
    ]);

    const beforeMem = db.prepare('SELECT weight, sample_size FROM hermes_memory WHERE tag = ?').get('clutch_play');
    const m1 = recordPublishTargetMetrics(db, { targetId: tYt.id, views: 42000, retention_pct: 78, ctr_pct: 9.5, viewer_rating: 5 });
    const midMem = db.prepare('SELECT weight, sample_size FROM hermes_memory WHERE tag = ?').get('clutch_play');
    assert.ok(m1.memoryUpdates > 0 && midMem.sample_size === beforeMem.sample_size + 1 && midMem.weight > beforeMem.weight);

    const m2 = recordPublishTargetMetrics(db, { targetId: tIg.id, views: 30000, retention_pct: 72, ctr_pct: 8.0, viewer_rating: 4 });
    assert.ok(m2.fleetYield.length >= 2);
  } finally {
    db.close();
  }
});
