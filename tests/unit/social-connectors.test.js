import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDatabase,
  createJobRecord,
  insertPublishTargetsBatch,
  listPublishAttempts,
  recoverInterruptedPublishTargets,
  replaceClips,
  updatePublishTarget,
  upsertSocialAccount,
} from '../../server/db.js';
import { syncPublishedTargetMetrics } from '../../server/social/feedback.js';
import { executePublishTarget } from '../../server/social/queue.js';
import { pruneExpiredStagedObjects } from '../../server/social/upload.js';
import { storeAccountTokens } from '../../server/social/vault.js';

test('Connectors execute YouTube 308 resume, Meta IG EXPIRED container recovery, FB Reels, TikTok FILE_UPLOAD, and S3 cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-conn-'));
  const prevEnv = {
    CLIPSMITH_SOCIAL_KEY: process.env.CLIPSMITH_SOCIAL_KEY,
    YOUTUBE_API_BASE: process.env.YOUTUBE_API_BASE,
    META_GRAPH_BASE: process.env.META_GRAPH_BASE,
    TIKTOK_API_BASE: process.env.TIKTOK_API_BASE,
    TIKTOK_TRANSFER_MODE: process.env.TIKTOK_TRANSFER_MODE,
    CLIPSMITH_S3_ENDPOINT: process.env.CLIPSMITH_S3_ENDPOINT,
    CLIPSMITH_S3_BUCKET: process.env.CLIPSMITH_S3_BUCKET,
    CLIPSMITH_S3_ACCESS_KEY_ID: process.env.CLIPSMITH_S3_ACCESS_KEY_ID,
    CLIPSMITH_S3_SECRET_ACCESS_KEY: process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY,
    CLIPSMITH_S3_PUBLIC_BASE_URL: process.env.CLIPSMITH_S3_PUBLIC_BASE_URL,
  };
  process.env.CLIPSMITH_SOCIAL_KEY = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

  const s3Objects = new Map();
  let ytPutCount = 0;
  let ytVerifyCount = 0;
  let igPollCount = 0;
  let igCreateCount = 0;
  let igPublishCount = 0;
  let s3DeletedKeys = [];

  const mockSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const u = req.url || '';

      // Mock S3 Bucket routes
      if (u.startsWith('/bucket/')) {
        const key = decodeURIComponent(u.slice('/bucket/'.length));
        if (req.method === 'PUT') {
          s3Objects.set(key, Buffer.concat(chunks));
          res.statusCode = 200;
          return res.end();
        }
        if (req.method === 'HEAD') {
          if (!s3Objects.has(key)) { res.statusCode = 404; return res.end(); }
          res.setHeader('Content-Length', String(s3Objects.get(key).length));
          res.statusCode = 200;
          return res.end();
        }
        if (req.method === 'DELETE') {
          s3Objects.delete(key);
          s3DeletedKeys.push(key);
          res.statusCode = 204;
          return res.end();
        }
      }

      res.setHeader('Content-Type', 'application/json');
      // YouTube resumable upload mock
      if (u.startsWith('/upload/youtube/v3/videos') && req.method === 'POST') {
        res.setHeader('Location', `${mockBase}/yt-upload-session`);
        res.statusCode = 200;
        return res.end('{}');
      }
      if (u === '/yt-upload-session' && req.method === 'PUT') {
        ytPutCount++;
        if (ytPutCount === 1) {
          res.statusCode = 308;
          res.setHeader('Range', 'bytes=0-3');
          return res.end();
        }
        return res.end(JSON.stringify({ id: 'yt_vid_ok_1' }));
      }
      if (u.startsWith('/youtube/v3/videos') && req.method === 'GET') {
        ytVerifyCount++;
        return res.end(JSON.stringify({ items: [{ id: 'yt_vid_ok_1', status: { privacyStatus: 'unlisted' } }] }));
      }

      // Meta IG & FB mocks
      if (u.includes('/content_publishing_limit')) {
        return res.end(JSON.stringify({ data: [{ quota_usage: 2, config: { quota_total: 50 } }] }));
      }
      if (u.endsWith('/media') && req.method === 'POST') {
        igCreateCount++;
        return res.end(JSON.stringify({ id: `ig_cont_${igCreateCount}` }));
      }
      if (u.startsWith('/ig_cont_1?')) {
        return res.end(JSON.stringify({ status_code: 'EXPIRED', status: 'Container expired' }));
      }
      if (u.startsWith('/ig_cont_2?')) {
        igPollCount++;
        return res.end(JSON.stringify({ status_code: igPollCount >= 1 ? 'FINISHED' : 'IN_PROGRESS' }));
      }
      if (u.endsWith('/media_publish') && req.method === 'POST') {
        igPublishCount++;
        return res.end(JSON.stringify({ id: 'ig_media_99' }));
      }
      if (u.startsWith('/ig_media_99?')) {
        return res.end(JSON.stringify({ id: 'ig_media_99', permalink: 'https://instagram.com/reel/ig_media_99' }));
      }
      if (u.endsWith('/video_reels') && req.method === 'POST' && bodyStr.includes('upload_phase=start')) {
        return res.end(JSON.stringify({ video_id: 'fb_vid_1', upload_url: `${mockBase}/fb-rupload` }));
      }
      if (u === '/fb-rupload' && req.method === 'POST') {
        return res.end(JSON.stringify({ success: true }));
      }
      if (u.endsWith('/video_reels') && req.method === 'POST' && bodyStr.includes('upload_phase=finish')) {
        return res.end(JSON.stringify({ success: true }));
      }
      if (u.startsWith('/fb_vid_1?')) {
        return res.end(JSON.stringify({ id: 'fb_vid_1', permalink_url: '/reel/fb_vid_1' }));
      }

      // TikTok v2 mocks
      if (u.endsWith('/v2/post/publish/creator_info/query/')) {
        return res.end(JSON.stringify({ data: { privacy_level_options: ['SELF_ONLY'], max_video_post_duration_sec: 60 } }));
      }
      if (u.endsWith('/v2/post/publish/video/init/')) {
        return res.end(JSON.stringify({ data: { publish_id: 'tt_pub_1', upload_url: `${mockBase}/tt-upload` } }));
      }
      if (u === '/tt-upload' && req.method === 'PUT') {
        res.statusCode = 201;
        return res.end('{}');
      }
      if (u.endsWith('/v2/post/publish/status/fetch/')) {
        return res.end(JSON.stringify({ data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['tt_live_1'] } }));
      }

      res.statusCode = 404;
      res.end('{}');
    });
  });

  await new Promise(r => mockSrv.listen(0, '127.0.0.1', r));
  const mockBase = `http://127.0.0.1:${mockSrv.address().port}`;
  const db = createDatabase(':memory:');

  try {
    process.env.YOUTUBE_API_BASE = mockBase;
    process.env.META_GRAPH_BASE = mockBase;
    process.env.TIKTOK_API_BASE = mockBase;
    process.env.TIKTOK_TRANSFER_MODE = 'FILE_UPLOAD';
    process.env.CLIPSMITH_S3_ENDPOINT = mockBase;
    process.env.CLIPSMITH_S3_BUCKET = 'bucket';
    process.env.CLIPSMITH_S3_ACCESS_KEY_ID = 'ak';
    process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY = 'sk';
    process.env.CLIPSMITH_S3_PUBLIC_BASE_URL = `${mockBase}/bucket`;

    const mp4 = path.join(tmpDir, 'clip.mp4');
    fs.writeFileSync(mp4, Buffer.from('0123456789ABCDEF'));
    const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: mp4, title: 'Conn Test', target_count: 1 }).job;
    const [clip] = replaceClips(db, job.id, [{
      start_sec: 0, end_sec: 10, duration_sec: 10, start_label: '0:00', end_label: '0:10',
      hook: 'Clutch', caption: 'Cap', rationale: 'R', tags: ['clutch_play'], score: 90, base_score: 90, feedback_boost: 0,
      render_status: 'rendered', render_path: mp4,
    }]);

    const yt = upsertSocialAccount(db, { platform: 'youtube', external_id: 'yt1', handle: '@yt' });
    const ig = upsertSocialAccount(db, { platform: 'instagram', external_id: 'ig1', handle: '@ig' });
    const fb = upsertSocialAccount(db, { platform: 'facebook', external_id: 'fb1', handle: '@fb' });
    const tt = upsertSocialAccount(db, { platform: 'tiktok', external_id: 'tt1', handle: '@tt' });
    for (const a of [yt, ig, fb, tt]) {
      storeAccountTokens(db, a.id, { accessToken: `tok_${a.platform}`, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
    }

    const targets = insertPublishTargetsBatch(db, [
      { job_id: job.id, clip_id: clip.id, account_id: yt.id, platform: 'youtube', rendered_title: 'YT', rendered_caption: 'YT C', caption_hash: 'h1' },
      { job_id: job.id, clip_id: clip.id, account_id: ig.id, platform: 'instagram', rendered_title: 'IG', rendered_caption: 'IG C', caption_hash: 'h2' },
      { job_id: job.id, clip_id: clip.id, account_id: fb.id, platform: 'facebook', rendered_title: 'FB', rendered_caption: 'FB C', caption_hash: 'h3' },
      { job_id: job.id, clip_id: clip.id, account_id: tt.id, platform: 'tiktok', rendered_title: 'TT', rendered_caption: 'TT C', caption_hash: 'h4' },
    ]);

    const ytOut = await executePublishTarget(db, targets[0].id);
    assert.equal(ytOut.status, 'published');
    assert.equal(ytOut.remote_id, 'yt_vid_ok_1');
    assert.equal(ytOut.options.video_id, 'yt_vid_ok_1');
    assert.equal(ytOut.options.upload_uri, undefined);
    assert.equal(ytPutCount, 2, 'YouTube 308 resume must finish in 2 PUT slices');
    db.prepare("UPDATE publish_targets SET status = 'uploading', remote_id = NULL, published_at = NULL WHERE id = ?").run(targets[0].id);
    assert.equal(recoverInterruptedPublishTargets(db), 1);
    assert.equal((await executePublishTarget(db, targets[0].id)).status, 'published');
    assert.equal(ytPutCount, 2, 'recovery must verify the persisted YouTube video ID instead of re-uploading');
    assert.equal(ytVerifyCount, 2);

    // First IG attempt hits EXPIRED container and clears stale container_id; second succeeds cleanly!
    const igFail1 = await executePublishTarget(db, targets[1].id);
    assert.equal(igFail1.status, 'failed');
    assert.equal(igFail1.options.container_id, undefined, 'EXPIRED container must be cleared before retry');
    // Still pending FB sibling shares same S3 object key, so S3 file must remain until FB finishes!
    assert.equal(s3DeletedKeys.length, 0);

    // IG uploaded & verified cleanly; since FB hasn't staged yet, S3 cleans up immediately after IG.
    const igOk = await executePublishTarget(db, targets[1].id);
    assert.equal(igOk.status, 'published');
    assert.equal(igOk.remote_id, 'ig_media_99');
    assert.equal(igOk.options.published_media_id, 'ig_media_99');
    assert.equal(s3DeletedKeys.length, 1);

    db.prepare("UPDATE publish_targets SET status = 'uploading', remote_id = NULL, published_at = NULL WHERE id = ?").run(targets[1].id);
    assert.equal(recoverInterruptedPublishTargets(db), 1);
    const igRecovered = await executePublishTarget(db, targets[1].id);
    assert.equal(igRecovered.status, 'published');
    assert.equal(igPublishCount, 1, 'recovery must verify the persisted media ID instead of repeating media_publish');

    const fbOk = await executePublishTarget(db, targets[2].id);
    assert.equal(fbOk.status, 'paused');
    assert.equal(fbOk.remote_id, 'fb_vid_1');
    assert.equal(fbOk.last_error_code, 'REMOTE_UNPUBLISHED');
    assert.equal(s3DeletedKeys.length, 3);
    assert.equal(s3Objects.size, 0, 'No orphan S3 objects should remain after all Meta targets complete');

    const ttOk = await executePublishTarget(db, targets[3].id);
    assert.equal(ttOk.status, 'published');
    assert.equal(ttOk.remote_id, 'tt_live_1');
    assert.ok(listPublishAttempts(db, targets[0].id).length >= 2);
  } finally {
    db.close();
    await new Promise(r => mockSrv.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pruneExpiredStagedObjects deletes only expired S3 clips not referenced by active publish targets', async () => {
  const prevEnv = {
    CLIPSMITH_SOCIAL_S3_TTL_HOURS: process.env.CLIPSMITH_SOCIAL_S3_TTL_HOURS,
    CLIPSMITH_S3_ENDPOINT: process.env.CLIPSMITH_S3_ENDPOINT,
    CLIPSMITH_S3_BUCKET: process.env.CLIPSMITH_S3_BUCKET,
    CLIPSMITH_S3_ACCESS_KEY_ID: process.env.CLIPSMITH_S3_ACCESS_KEY_ID,
    CLIPSMITH_S3_SECRET_ACCESS_KEY: process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY,
  };
  const deleted = [];
  const oldIso = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const freshIso = new Date(Date.now() - 3_600_000).toISOString();

  const srv = http.createServer((req, res) => {
    const u = req.url || '';
    if (req.method === 'GET' && u.startsWith('/bucket?')) {
      res.setHeader('Content-Type', 'application/xml');
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>
        <IsTruncated>false</IsTruncated>
        <Contents><Key>clips/j1/orphan_old.mp4</Key><LastModified>${oldIso}</LastModified></Contents>
        <Contents><Key>clips/j1/active_old.mp4</Key><LastModified>${oldIso}</LastModified></Contents>
        <Contents><Key>clips/j1/fresh.mp4</Key><LastModified>${freshIso}</LastModified></Contents>
      </ListBucketResult>`);
    }
    if (req.method === 'DELETE' && u.startsWith('/bucket/')) {
      deleted.push(decodeURIComponent(u.slice('/bucket/'.length)));
      res.statusCode = 204;
      return res.end();
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const db = createDatabase(':memory:');
  try {
    process.env.CLIPSMITH_SOCIAL_S3_TTL_HOURS = '12';
    process.env.CLIPSMITH_S3_ENDPOINT = `http://127.0.0.1:${srv.address().port}`;
    process.env.CLIPSMITH_S3_BUCKET = 'bucket';
    process.env.CLIPSMITH_S3_ACCESS_KEY_ID = 'ak';
    process.env.CLIPSMITH_S3_SECRET_ACCESS_KEY = 'sk';

    const tmpMp4 = path.join(os.tmpdir(), `clipsmith-ttl-${Date.now()}.mp4`);
    fs.writeFileSync(tmpMp4, 'ok');
    try {
      const job = createJobRecord(db, { source_type: 'file', stream_url: '', source_path: tmpMp4, title: 'TTL Job', target_count: 1 }).job;
      const [clip] = replaceClips(db, job.id, [{
        start_sec: 0, end_sec: 5, duration_sec: 5, start_label: '0:00', end_label: '0:05',
        hook: 'H', caption: 'C', rationale: 'R', tags: ['reaction'], score: 85, base_score: 85, feedback_boost: 0,
        render_status: 'rendered', render_path: tmpMp4,
      }]);
      const ig = upsertSocialAccount(db, { platform: 'instagram', external_id: 'ig_ttl', handle: '@igttl' });
      const [tgt] = insertPublishTargetsBatch(db, [{
        job_id: job.id, clip_id: clip.id, account_id: ig.id, platform: 'instagram',
        rendered_title: 'T', rendered_caption: 'C', caption_hash: 'h_ttl',
      }]);
      updatePublishTarget(db, tgt.id, { public_object_key: 'clips/j1/active_old.mp4' });

      const report = await pruneExpiredStagedObjects(db);
      assert.equal(report.scanned, 3);
      assert.equal(report.deleted, 1);
      assert.deepEqual(deleted, ['clips/j1/orphan_old.mp4']);
    } finally {
      try { fs.unlinkSync(tmpMp4); } catch {}
    }
  } finally {
    db.close();
    await new Promise(r => srv.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('syncPublishedTargetMetrics pulls YT/IG/FB stats, updates Hermes memory, and deduplicates unchanged polling', async () => {
  const prevEnv = {
    CLIPSMITH_SOCIAL_KEY: process.env.CLIPSMITH_SOCIAL_KEY,
    YOUTUBE_API_BASE: process.env.YOUTUBE_API_BASE,
    META_GRAPH_BASE: process.env.META_GRAPH_BASE,
  };
  process.env.CLIPSMITH_SOCIAL_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  const srv = http.createServer((req, res) => {
    const u = req.url || '';
    res.setHeader('Content-Type', 'application/json');
    if (u.startsWith('/youtube/v3/videos')) {
      return res.end(JSON.stringify({ items: [{ id: 'yt_s1', statistics: { viewCount: '5400', likeCount: '310', commentCount: '22' } }] }));
    }
    if (u.startsWith('/ig_s1/insights')) {
      return res.end(JSON.stringify({ data: [{ name: 'plays', values: [{ value: 9800 }] }, { name: 'shares', values: [{ value: 41 }] }] }));
    }
    if (u.startsWith('/ig_s1?')) {
      return res.end(JSON.stringify({ like_count: 620, comments_count: 19 }));
    }
    if (u.startsWith('/fb_s1?')) {
      return res.end(JSON.stringify({ views: 2100, likes: { summary: { total_count: 95 } }, comments: { summary: { total_count: 8 } } }));
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const db = createDatabase(':memory:');
  try {
    process.env.YOUTUBE_API_BASE = base;
    process.env.META_GRAPH_BASE = base;

    const job = createJobRecord(db, { source_type: 'url', stream_url: 'https://example.com/v.mp4', title: 'Sync Job', target_count: 1 }).job;
    const [clip] = replaceClips(db, job.id, [{
      start_sec: 0, end_sec: 12, duration_sec: 12, start_label: '0:00', end_label: '0:12',
      hook: 'Synced Clutch', caption: 'Cap', rationale: 'R', tags: ['clutch_play'], score: 90, base_score: 90, feedback_boost: 0, render_status: 'rendered',
    }]);

    const yt = upsertSocialAccount(db, { platform: 'youtube', external_id: 'yt_ch_sync', handle: '@ytsync' });
    const ig = upsertSocialAccount(db, { platform: 'instagram', external_id: 'ig_sync', handle: '@igsync' });
    const fb = upsertSocialAccount(db, { platform: 'facebook', external_id: 'fb_sync', handle: '@fbsync' });
    for (const a of [yt, ig, fb]) {
      storeAccountTokens(db, a.id, { accessToken: `tok_${a.platform}`, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
    }
    const tgts = insertPublishTargetsBatch(db, [
      { job_id: job.id, clip_id: clip.id, account_id: yt.id, platform: 'youtube', rendered_title: 'Y', rendered_caption: 'YC', caption_hash: 'sy1' },
      { job_id: job.id, clip_id: clip.id, account_id: ig.id, platform: 'instagram', rendered_title: 'I', rendered_caption: 'IC', caption_hash: 'sy2' },
      { job_id: job.id, clip_id: clip.id, account_id: fb.id, platform: 'facebook', rendered_title: 'F', rendered_caption: 'FC', caption_hash: 'sy3' },
    ]);
    updatePublishTarget(db, tgts[0].id, { status: 'published', remote_id: 'yt_s1', published_at: new Date().toISOString() });
    updatePublishTarget(db, tgts[1].id, { status: 'published', remote_id: 'ig_s1', published_at: new Date().toISOString() });
    updatePublishTarget(db, tgts[2].id, { status: 'published', remote_id: 'fb_s1', published_at: new Date().toISOString() });

    const beforeMem = db.prepare('SELECT sample_size FROM hermes_memory WHERE tag = ?').get('clutch_play');
    const first = await syncPublishedTargetMetrics(db);
    assert.equal(first.checked, 3);
    assert.equal(first.updated, 3);
    assert.equal(first.errors.length, 0);

    const rows = db.prepare('SELECT platform, views, likes, shares, source FROM publish_metrics ORDER BY platform').all();
    assert.equal(rows.length, 3);
    assert.equal(rows.every(r => r.source === 'api_sync'), true);
    assert.equal(rows.find(r => r.platform === 'instagram').views, 9800);
    assert.equal(rows.find(r => r.platform === 'youtube').views, 5400);
    assert.equal(rows.find(r => r.platform === 'facebook').views, 2100);

    const afterMem = db.prepare('SELECT sample_size FROM hermes_memory WHERE tag = ?').get('clutch_play');
    assert.ok(afterMem.sample_size > beforeMem.sample_size);

    // Repeat sync with identical upstream counts must skip instead of duplicating snapshots
    const second = await syncPublishedTargetMetrics(db);
    assert.equal(second.updated, 0);
    assert.equal(second.skipped, 3);
  } finally {
    db.close();
    await new Promise(r => srv.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
