import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase, createJobRecord } from '../../server/db.js';
import { assertPublicSourceUrl, isPrivateHostname, isPrivateIp } from '../../server/infra/url-guard.js';
import { buildYtdlpDownloadArgs, executeIngestStage } from '../../server/pipeline/stages/ingest.js';
import { downloadVodWithRecovery } from '../../server/pipeline/stages/ingest-download.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('IPv4 private/reserved classification covers boundaries', () => {
  const privateIps = [
    '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.1', '127.5.0.1',
    '169.254.1.1', '0.0.0.0', '0.1.2.3', '100.64.0.1', '100.127.9.9', '198.18.0.1', '198.19.0.1',
    '192.0.0.170', '224.0.0.1', '239.1.1.1', '255.255.255.255',
  ];
  for (const ip of privateIps) assert.equal(isPrivateIp(ip), true, `${ip} should be private/reserved`);

  const publicIps = ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.128.0.1', '192.169.0.1', '198.20.0.1', '223.0.0.1'];
  for (const ip of publicIps) assert.equal(isPrivateIp(ip), false, `${ip} should be public`);
});

test('IPv6 private classification covers loopback, link-local, ULA, multicast, mapped, and public', () => {
  const privateIps = ['::1', '::', 'fe80::1', 'febf::1', 'fd00::1', 'fc12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1'];
  for (const ip of privateIps) assert.equal(isPrivateIp(ip), true, `${ip} should be private/reserved`);

  const publicIps = ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'];
  for (const ip of publicIps) assert.equal(isPrivateIp(ip), false, `${ip} should be public`);
});

test('private hostname detection blocks localhost names and literal private IPs without DNS', () => {
  assert.equal(isPrivateHostname('localhost'), true);
  assert.equal(isPrivateHostname('api.localhost'), true);
  assert.equal(isPrivateHostname('127.0.0.1'), true);
  assert.equal(isPrivateHostname('192.168.1.20'), true);
  assert.equal(isPrivateHostname('example.com'), false);
  assert.equal(isPrivateHostname('8.8.8.8'), false);
});

test('assertPublicSourceUrl allows public resolutions and rejects private resolutions', async () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const ok = await assertPublicSourceUrl('https://example.com/vod.mp4', { lookupFn: publicLookup });
  assert.equal(ok.checked, true);
  assert.deepEqual(ok.addresses, ['93.184.216.34']);

  const privateLookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.9', family: 4 }];
  await assert.rejects(
    assertPublicSourceUrl('https://example.com/vod.mp4', { lookupFn: privateLookup }),
    /resolves to private\/reserved address 10\.0\.0\.9/,
  );

  await assert.rejects(
    assertPublicSourceUrl('https://example.com/vod.mp4', { lookupFn: async () => { throw new Error('ENOTFOUND'); } }),
    /Could not verify source host/,
  );
});

test('assertPublicSourceUrl blocks literal private hosts and bad schemes, and skips checks when LAN sources are allowed', async () => {
  const mustNotLookup = async () => { throw new Error('lookup must not be called'); };
  await assert.rejects(assertPublicSourceUrl('http://127.0.0.1:8080/vod.mp4', { lookupFn: mustNotLookup }), /private, loopback, or reserved/);
  await assert.rejects(assertPublicSourceUrl('http://[::1]/vod.mp4', { lookupFn: mustNotLookup }), /private, loopback, or reserved/);
  await assert.rejects(assertPublicSourceUrl('http://localhost:8080/vod.mp4', { lookupFn: mustNotLookup }), /private, loopback, or reserved/);
  await assert.rejects(assertPublicSourceUrl('ftp://example.com/vod.mp4', { lookupFn: mustNotLookup }), /Unsupported URL scheme/);

  const allowed = await assertPublicSourceUrl('http://127.0.0.1:8080/vod.mp4', { allowPrivate: true, lookupFn: mustNotLookup });
  assert.equal(allowed.checked, false);
});

test('ingest rejects loopback VOD URLs by default before any download attempt', async () => {
  const prevAllow = process.env.CLIPSMITH_ALLOW_PRIVATE_URLS;
  delete process.env.CLIPSMITH_ALLOW_PRIVATE_URLS;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-ssrf-ingest-'));
  const db = createDatabase(':memory:');
  try {
    const bundle = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'http://127.0.0.1:9/vod.mp4',
      title: 'SSRF ingest probe',
      authorized: true,
    });
    const jobDir = path.join(tmpRoot, bundle.job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    await assert.rejects(
      executeIngestStage({
        db,
        jobId: bundle.job.id,
        jobsDir: tmpRoot,
        jobDir,
        fromStage: 'ingest',
        registerChild: () => {},
        onProgress: () => {},
      }),
      /private, loopback, or reserved/,
    );
  } finally {
    db.close();
    if (prevAllow === undefined) delete process.env.CLIPSMITH_ALLOW_PRIVATE_URLS;
    else process.env.CLIPSMITH_ALLOW_PRIVATE_URLS = prevAllow;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('buildYtdlpDownloadArgs uses valid yt-dlp flags and downloadVodWithRecovery blocks private resolved URLs', async () => {
  const args = buildYtdlpDownloadArgs({ url: 'https://example.com/vod.mp4', jobDir: os.tmpdir(), maxHeight: 720 });
  assert.ok(args.includes('--no-playlist'));
  assert.equal(args.includes('--proto'), false);
  assert.equal(args.includes('--proto-redir'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-dl-ssrf-'));
  try {
    for (const badUrl of ['http://127.0.0.1/secret.mp4', 'file:///etc/passwd']) {
      await assert.rejects(
        () => downloadVodWithRecovery({
          ytdlp: 'yt-dlp', ffmpeg: null, streamUrl: 'https://example.com/vod', jobDir: tmpDir,
          srcSigPath: path.join(tmpDir, 'signals.json'), maxHeight: 720, maxFilesizeMb: 0,
          idleTimeoutMs: 5000, jsRuntimeArgs: [], act: {}, registerChild: () => {}, report: () => {},
          allowPrivateUrls: false,
          runCmd: async () => ({ code: 0, stdout: JSON.stringify({ is_live: false, requested_formats: [{ url: badUrl }] }), stderr: '' }),
        }),
        /Blocked|Unsupported URL scheme/,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
