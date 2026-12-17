import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import {
  extractCreatorSignalsFromTranscript,
  formatCreatorContextNote,
  updateCreatorProfileFromJob,
} from '../../server/hermes/creator-profile.js';
import {
  parseChannelFeedXml,
  pollWatchedChannel,
  resolveChannelFeedSpec,
  upsertWatchedChannel,
} from '../../server/infra/watch-channels.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-p2-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  process.env.CLIPSMITH_DB_PATH = path.join(dir, 'test.db');
  process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = 'true';
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('Phase 2 RSS watch scheduler parses Atom/RSS, dedupes videos, and queues jobs', async () => {
  await withTempEnv(async () => {
    const db = getDb();
    const spec = resolveChannelFeedSpec({ channelUrl: 'https://www.youtube.com/channel/UC1234567890abcdef' });
    assert.equal(spec.feedUrl, 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890abcdef');

    const ch = upsertWatchedChannel(db, {
      platform: 'youtube',
      channel_url: 'https://198.51.100.10/feed.xml',
      channel_name: 'Demo Streamer',
      backlog_mode: 'latest',
      job_template: { preset: 'gaming', target_count: 5 },
    });

    const xml = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <entry><yt:videoId>vid_new_2</yt:videoId><title> Insane Clutch </title><link href="https://youtube.com/watch?v=vid_new_2"/></entry>
      <entry><yt:videoId>vid_old_1</yt:videoId><title>Older Stream</title><link href="https://youtube.com/watch?v=vid_old_1"/></entry>
    </feed>`;

    const queued = [];
    const r1 = await pollWatchedChannel(db, ch, {
      fetchFn: async () => ({ ok: true, status: 200, text: async () => xml }),
      enqueueFn: id => queued.push(id),
    });
    assert.equal(r1.createdJobs.length, 1);
    assert.equal(queued.length, 1);

    const updated = db.prepare('SELECT * FROM watched_channels WHERE id = ?').get(ch.id);
    const r2 = await pollWatchedChannel(db, updated, {
      fetchFn: async () => ({ ok: true, status: 200, text: async () => xml }),
      enqueueFn: id => queued.push(id),
    });
    assert.equal(r2.createdJobs.length, 0);
    assert.equal(parseChannelFeedXml('<rss><channel><item><guid>g1</guid><title>T</title><link>https://x.test/v1</link></item></channel></rss>').length, 1);
  });
});

test('Phase 2 Creator Profile learns topics, catchphrases, series, guests & serves HTTP routes', async () => {
  await withTempEnv(async () => {
    const db = getDb(process.env.CLIPSMITH_DB_PATH);
    const segs = [
      { text: 'Welcome back to speedrun challenge guys let us clutch again' },
      { text: 'speedrun challenge clutch again [laughter] crazy speedrun' },
    ];
    const sigs = extractCreatorSignalsFromTranscript({ title: 'Speedrun Challenge Ep. 14 with Alex Mercer', segments: segs });
    assert.ok(sigs.topics.some(t => t.keyword === 'speedrun'));
    assert.ok(sigs.catchphrases.some(c => c.phrase === 'speedrun challenge'));
    assert.ok(sigs.collaborators.some(c => c.name.includes('Alex Mercer')));
    assert.equal(sigs.series[0].episode, 14);

    const profile = updateCreatorProfileFromJob(db, { job: { creator_key: 'yt:UC123', title: 'Speedrun Challenge Ep. 14' }, segments: segs });
    assert.ok(formatCreatorContextNote(profile)?.includes('topics='));

    const app = createApp({ dbPath: process.env.CLIPSMITH_DB_PATH, disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const res = await (await fetch(`http://127.0.0.1:${port}/api/hermes/creator-profiles`)).json();
      assert.equal(res.profiles.length, 1);
      const wRes = await (await fetch(`http://127.0.0.1:${port}/api/watched-channels`)).json();
      assert.ok(Array.isArray(wRes.channels));
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});
