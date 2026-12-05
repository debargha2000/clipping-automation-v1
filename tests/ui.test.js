import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { closeDb, createJobRecord, getDb, replaceClips, replaceTranscript, updateJob } from '../server/db.js';
import { PROJECT_ROOT } from '../server/paths.js';

function findChromeBinary() {
  const candidates = process.platform === 'win32'
    ? [
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      ]
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(p => fs.existsSync(p)) || null;
}

async function waitForDevToolsPort(userDataDir, timeoutMs = 8000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (Number(lines[0]) > 0) return Number(lines[0]);
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for headless browser DevToolsActivePort');
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const exceptions = [];

    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
      resolve({
        send,
        exceptions,
        close: () => { try { ws.close(); } catch {} },
      });
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        exceptions.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });
  });
}

async function waitForText(cdp, expected, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: 'document.body ? document.body.innerText : ""',
      returnByValue: true,
    });
    const text = String(r?.result?.value || '');
    if (text.includes(expected)) return text;
    await new Promise(r2 => setTimeout(r2, 150));
  }
  const final = await cdp.send('Runtime.evaluate', { expression: 'document.body?.innerText || ""', returnByValue: true });
  throw new Error(`Timed out waiting for UI text "${expected}". Seen:\n${String(final?.result?.value || '').slice(0, 600)}`);
}

test('Headless browser DOM smoke test across all SPA routes and interactive timeline/trim controls', { skip: !findChromeBinary() || !fs.existsSync(path.join(PROJECT_ROOT, 'dist', 'index.html')) }, async () => {
  const chromeBin = findChromeBinary();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clipsmith-ui-test-'));
  const chromeProfile = path.join(tmpRoot, 'chrome-profile');
  fs.mkdirSync(chromeProfile, { recursive: true });
  const prevDataDir = process.env.CLIPSMITH_DATA_DIR;
  process.env.CLIPSMITH_DATA_DIR = tmpRoot;
  const dbPath = path.join(tmpRoot, 'clipsmith.db');

  let server;
  let chromeProc;
  let cdp;
  try {
    const app = createApp({ dbPath, disableWorker: true, distDir: path.join(PROJECT_ROOT, 'dist') });
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const db = getDb();

    // Seed a completed job with multimodal signals & 2 batches (rendered + on-demand)
    const bundle = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'https://example.com/vod.mp4',
      title: 'UI Smoke VOD',
      preset: 'gaming',
      reframe_mode: 'split_screen',
      discovery_mode: 'all_best',
      render_policy: 'top_n',
      render_top_n: 1,
      hermes_reasoning: 'high',
      subtitle_style: 'karaoke',
      show_hook_banner: true,
      target_count: 6,
    });
    updateJob(db, bundle.job.id, { status: 'done', current_stage: 'package', duration_sec: 180 });
    replaceTranscript(db, bundle.job.id, [
      { start_sec: 8, end_sec: 16, text: 'Wait for this setup into a wild clutch!' },
      { start_sec: 45, end_sec: 55, text: 'No way everyone saw that reaction!' },
    ]);
    replaceClips(db, bundle.job.id, [
      {
        start_sec: 8, end_sec: 22, duration_sec: 14, start_label: '0:08', end_label: '0:22',
        hook: 'Insane clutch setup', caption: 'Watch this', excerpt: 'Wait for this setup into a wild clutch!',
        rationale: '[Audio +2.8σ] Strong opening clutch', tags: ['clutch_play'],
        score: 88, base_score: 84, feedback_boost: 4, render_status: 'not_rendered',
      },
    ]);
    const jobDir = path.join(tmpRoot, 'jobs', bundle.job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    fs.writeFileSync(path.join(jobDir, 'signals.json'), JSON.stringify({
      version: 2,
      audioTimeline: [{ t: 12, rms_db: -10 }],
      visualTimeline: [{ t: 12, mafd: 14, sceneScore: 10 }],
      heatmap: [],
      chapters: [],
      hotspots: [{ peak_sec: 48, start_sec: 40, end_sec: 58, peak_score: 86, signal_count: 2, reasons: ['Audio spike', 'Scene burst'] }],
      curveSummary: [0.3, 1.5, 2.9, 1.1, 0.4],
    }));

    chromeProc = spawn(chromeBin, [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      `--user-data-dir=${chromeProfile}`,
      '--remote-debugging-port=0',
      'about:blank',
    ], { windowsHide: true, stdio: 'ignore' });

    const devPort = await waitForDevToolsPort(chromeProfile);
    const targetsRes = await fetch(`http://127.0.0.1:${devPort}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find(t => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected page DevTools WebSocket target');

    cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // 1. Dashboard (/)
    await cdp.send('Page.navigate', { url: `${base}/` });
    const dashText = await waitForText(cdp, 'UI Smoke VOD');
    assert.ok(dashText.includes('Turn a video or stream'));

    // 2. New Job (/new) - check new UI options
    await cdp.send('Page.navigate', { url: `${base}/new` });
    const newText = await waitForText(cdp, 'Split cam 9:16');
    assert.ok(newText.includes('Karaoke highlight'));
    assert.ok(newText.includes('High (deep critique)'));
    assert.ok(newText.includes('All probable best reels'));

    // 3. Job Detail (/jobs/:id) - check ExcitementTimeline, Trim Controls, and clickable manual clip add
    await cdp.send('Page.navigate', { url: `${base}/jobs/${bundle.job.id}` });
    const detailText = await waitForText(cdp, 'Peak & Signal Timeline');
    assert.ok(detailText.includes('Candidate Clips (1)'));
    assert.ok(detailText.toLowerCase().includes('start (s)') && detailText.toLowerCase().includes('end (s)'));

    await cdp.send('Runtime.evaluate', {
      expression: 'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Add clip at window"))?.click()',
    });
    const afterManualText = await waitForText(cdp, 'Candidate Clips (2)');
    assert.ok(afterManualText.includes('Added manual clip'));

    // 4. Hermes Agent (/hermes)
    await cdp.send('Page.navigate', { url: `${base}/hermes` });
    await waitForText(cdp, 'Learned heuristics');

    // 5. System Diagnostics (/setup) - verify Whisper runtime card
    await cdp.send('Page.navigate', { url: `${base}/setup` });
    const setupText = await waitForText(cdp, 'Local faster-whisper (.venv)');
    assert.ok(setupText.includes('CPU int8') || setupText.includes('CUDA GPU'));

    assert.equal(cdp.exceptions.length, 0, `Unexpected browser JS exceptions: ${cdp.exceptions.join('; ')}`);
  } finally {
    cdp?.close();
    if (chromeProc?.pid) {
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/T', '/F', '/PID', String(chromeProc.pid)], { stdio: 'ignore' }); } catch {}
      } else {
        try { chromeProc.kill('SIGKILL'); } catch {}
      }
    }
    server?.closeAllConnections?.();
    await new Promise(r => server ? server.close(r) : r());
    closeDb();
    if (prevDataDir === undefined) delete process.env.CLIPSMITH_DATA_DIR;
    else process.env.CLIPSMITH_DATA_DIR = prevDataDir;
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); } catch {}
  }
});
