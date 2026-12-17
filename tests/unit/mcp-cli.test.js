import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db/connection.js';
import { createJobRecord, replaceClips, replaceTranscript } from '../../server/db/repositories.js';

function withTempEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-mcp-test-'));
  const prev = { ...process.env };
  process.env.CLIPSMITH_DATA_DIR = dir;
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    closeDb();
    for (const k of Object.keys(process.env)) { if (!(k in prev)) delete process.env[k]; }
    Object.assign(process.env, prev);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

async function rpc(port, body, headers = {}) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('HTTP /mcp JSON-RPC handles initialize, tools/list, resources, batch & notifications, and clip tools', async () => {
  await withTempEnv(async dir => {
    const sampleFile = path.join(dir, 'sample.mp4');
    fs.writeFileSync(sampleFile, Buffer.from('00000018667479706d703432', 'hex'));
    const app = createApp({ disableWorker: true });
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const port = app.address().port;
    try {
      const initRes = await rpc(port, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.equal(initRes.status, 200);
      const initJson = await initRes.json();
      assert.equal(initJson.result.serverInfo.name, 'clipsmith-mcp');

      const notifRes = await rpc(port, { jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.equal(notifRes.status, 202);

      const toolsJson = await (await rpc(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
      const names = toolsJson.result.tools.map(t => t.name);
      for (const expected of ['process_video', 'get_job_status', 'list_clips', 'update_clip', 'recut_clip', 'add_subtitles', 'render_clip', 'export_job', 'publish_clip', 'list_accounts', 'suggest_broll', 'generate_voiceover']) {
        assert.ok(names.includes(expected), `Missing MCP tool ${expected}`);
      }

      const ssrfOut = await (await rpc(port, {
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'process_video', arguments: { source_type: 'url', stream_url: 'http://127.0.0.1:8080/live' } },
      })).json();
      assert.equal(ssrfOut.result.isError, true);

      const createdOut = await (await rpc(port, {
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: { name: 'process_video', arguments: { source_type: 'file', source_path: sampleFile, title: 'MCP Demo', preset: 'tutorial', enqueue: false } },
      })).json();
      assert.equal(createdOut.result?.isError, false, JSON.stringify(createdOut));
      const jobId = createdOut.result.structuredContent.job_id;
      assert.ok(jobId);

      const db = getDb();
      db.prepare('UPDATE jobs SET duration_sec = 40 WHERE id = ?').run(jobId);
      replaceTranscript(db, jobId, [
        { idx: 0, start_sec: 1, end_sec: 5, text: 'hello world first peak', words: [{ word: 'hello', start: 1, end: 2 }, { word: 'world', start: 2, end: 3 }] },
      ]);
      replaceClips(db, jobId, [{
        hook: 'Peak 1', caption: 'Cap', rationale: 'Strong hook', excerpt: 'hello world', tags: ['hook'],
        score: 88, duration_sec: 10, start_sec: 1, end_sec: 11, start_label: '00:01', end_label: '00:11',
      }]);

      const listOut = await (await rpc(port, {
        jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_clips', arguments: { job_id: jobId } },
      })).json();
      const clipId = listOut.result.structuredContent.clips[0].id;

      await rpc(port, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'update_clip', arguments: { clip_id: clipId, status: 'approved', hook: 'Sharp Peak' } } });
      const recutOut = await (await rpc(port, {
        jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'recut_clip', arguments: { clip_id: clipId, start_sec: 2, end_sec: 15 } },
      })).json();
      assert.equal(recutOut.result.structuredContent.clip.duration_sec, 13);

      const subsOut = await (await rpc(port, {
        jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'add_subtitles', arguments: { job_id: jobId, clip_id: clipId, subtitle_style: 'bold' } },
      })).json();
      assert.equal(subsOut.result.structuredContent.generated, 1);

      const resList = await (await rpc(port, { jsonrpc: '2.0', id: 9, method: 'resources/list' })).json();
      assert.ok(resList.result.resources.some(r => r.uri === `clipsmith://jobs/${jobId}`));

      const resRead = await (await rpc(port, { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: `clipsmith://jobs/${jobId}` } })).json();
      assert.ok(resRead.result.contents[0].text.includes('Sharp Peak'));
    } finally {
      await new Promise(r => app.close(r));
    }
  });
});

test('MCP STDIO server speaks clean newline-delimited JSON-RPC over stdin/stdout', async () => {
  await withTempEnv(async dir => {
    const child = spawn(process.execPath, ['scripts/mcp-stdio.mjs'], {
      env: { ...process.env, CLIPSMITH_DATA_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdoutBuf = '';
    child.stdout.on('data', chunk => { stdoutBuf += String(chunk); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_jobs', arguments: {} } })}\n`);
    child.stdin.end();
    await new Promise((resolve, reject) => {
      child.once('exit', code => (code === 0 ? resolve() : reject(new Error(`STDIO exited with ${code}`))));
    });
    const lines = stdoutBuf.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].result.serverInfo.name, 'clipsmith-mcp');
    assert.ok(Array.isArray(lines[1].result.structuredContent.jobs));
  });
});

test('Headless CLI creates jobs, inspects status & clips cleanly', async () => {
  await withTempEnv(async dir => {
    const db = getDb();
    const clipFile = path.join(dir, 'vod.mp4');
    fs.writeFileSync(clipFile, Buffer.from('00000018667479706d703432', 'hex'));
    const { job } = createJobRecord(db, {
      source_type: 'file', source_path: clipFile, title: 'CLI Job', preset: 'gaming', reframe_mode: 'dynamic_crop', target_count: 4,
    });
    closeDb();

    const runOut = JSON.parse(execFileSync(process.execPath, ['scripts/cli.mjs', 'run', clipFile, '--preset', 'podcast', '--no-worker', '--json'], {
      env: { ...process.env, CLIPSMITH_DATA_DIR: dir }, encoding: 'utf8',
    }));
    assert.ok(runOut.job_id);

    const statusOut = JSON.parse(execFileSync(process.execPath, ['scripts/cli.mjs', 'status', job.id, '--json'], {
      env: { ...process.env, CLIPSMITH_DATA_DIR: dir }, encoding: 'utf8',
    }));
    assert.equal(statusOut.job.title, 'CLI Job');

    const clipsOut = JSON.parse(execFileSync(process.execPath, ['scripts/cli.mjs', 'clips', job.id, '--json'], {
      env: { ...process.env, CLIPSMITH_DATA_DIR: dir }, encoding: 'utf8',
    }));
    assert.ok(Array.isArray(clipsOut.clips));
  });
});
