import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The upload server runs in a helper child process: spawnSync blocks this
// process's event loop, so an in-process server could never serve the
// watch-folder child (the TCP connection would sit unaccepted -> deadlock).
const UPLOAD_HELPER_SOURCE = `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const tmpRoot = process.argv[2];
const bodyPath = path.join(tmpRoot, 'upload-body.bin');
const portPath = path.join(tmpRoot, 'server-port.txt');

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/api/upload') {
      fs.writeFileSync(bodyPath, Buffer.concat(chunks));
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ file_path: path.join(tmpRoot, 'uploads', 'recording.mp4') }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/jobs') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'job-1' }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  req.on('error', () => {});
});

server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(portPath, String(server.address().port));
});
`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForFile(filePath, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf8').trim();
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${filePath}`);
}

test('watch-folder streams uploads without buffering and moves processed files', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-watch-stream-'));
  const fixtureBytes = Buffer.from(`CLIPSMITH-STREAM-FIXTURE-${process.pid}`.repeat(64));
  const helperPath = path.join(tmpRoot, 'upload-server.mjs');
  const bodyPath = path.join(tmpRoot, 'upload-body.bin');
  const portPath = path.join(tmpRoot, 'server-port.txt');
  fs.writeFileSync(helperPath, UPLOAD_HELPER_SOURCE);

  const serverChild = spawn(process.execPath, [helperPath, tmpRoot], { stdio: 'ignore' });
  try {
    const port = await waitForFile(portPath);
    const baseUrl = `http://127.0.0.1:${port}`;

    const watchDir = path.join(tmpRoot, 'watch');
    fs.mkdirSync(watchDir, { recursive: true });
    const clipPath = path.join(watchDir, 'clip.mp4');
    fs.writeFileSync(clipPath, fixtureBytes);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    fs.utimesSync(clipPath, fiveMinutesAgo, fiveMinutesAgo);

    const scriptPath = path.join(repoRoot, 'scripts', 'watch-folder.mjs');
    const env = { ...process.env };
    delete env.CLIPSMITH_TOKEN;
    const result = spawnSync(process.execPath, [scriptPath, watchDir, '--once', '--base-url', baseUrl], {
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });

    // Node v23.x/v24.0–v24.19 on Windows has a known process.exit()+fetch teardown bug
    // (nodejs/node#56645, fixed in v24.20.0 by nodejs/node#61999): the child can complete
    // all work correctly and still abort with a libuv UV_HANDLE_CLOSING assertion
    // (exit code 3221226505 / 0xC0000409). This predates the streaming change — the
    // previous buffered body aborts identically — so tolerate only that exact teardown
    // abort on affected Node versions and require exit 0 everywhere else.
    const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
    const nodeHasExitTeardownBug = nodeMajor === 23 || (nodeMajor === 24 && nodeMinor < 20);
    const knownTeardownAbort = nodeHasExitTeardownBug
      && result.status === 3221226505
      && /UV_HANDLE_CLOSING/.test(result.stderr || '');
    if (!knownTeardownAbort) {
      assert.equal(result.status, 0, `watch-folder exited with ${result.status} (stderr: ${result.stderr})`);
    }
    const stdoutLines = String(result.stdout || '').split(/\r?\n/).filter(Boolean);
    assert.ok(stdoutLines.length > 0, `watch-folder printed nothing to stdout (stderr: ${result.stderr})`);
    const payload = JSON.parse(stdoutLines[stdoutLines.length - 1]);
    assert.equal(payload.ok, true);
    assert.equal(payload.jobId, 'job-1');

    assert.ok(fs.existsSync(bodyPath), 'upload endpoint must receive a request body');
    const received = fs.readFileSync(bodyPath);
    assert.ok(received.equals(fixtureBytes), 'uploaded bytes must equal the original file');

    assert.equal(fs.existsSync(clipPath), false, 'submitted file must leave the watch dir');
    assert.ok(fs.existsSync(path.join(watchDir, 'processed', 'clip.mp4')), 'file must move into processed/');
  } finally {
    serverChild.kill();
    await Promise.race([
      new Promise(resolve => {
        if (serverChild.exitCode !== null || serverChild.signalCode !== null) return resolve();
        serverChild.once('exit', resolve);
      }),
      sleep(2_000),
    ]);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
