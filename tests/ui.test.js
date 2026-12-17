import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { closeDb, createJobRecord, getDb, replaceClips, replaceTranscript, updateJob, updateStage } from '../server/db.js';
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

async function waitForText(cdp, expected, timeoutMs = 15000) {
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
  const final = await cdp.send('Runtime.evaluate', {
    expression: 'JSON.stringify({ state: document.readyState, text: document.body?.innerText || "" })',
    returnByValue: true,
  });
  throw new Error(`Timed out waiting for UI text "${expected}". Seen (exceptions=${cdp.exceptions.join('; ') || 'none'}):\n${String(final?.result?.value || '').slice(0, 600)}`);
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
    const testDb = getDb(dbPath);
    const app = createApp({ dbPath, disableWorker: true, distDir: path.join(PROJECT_ROOT, 'dist'), db: testDb });
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const db = testDb;

    // Seed a completed job with multimodal signals & 2 batches (rendered + on-demand)
    const bundle = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'https://example.com/vod.mp4',
      title: 'UI Smoke VOD',
      preset: 'gaming',
      reframe_mode: 'dynamic_crop',
      discovery_mode: 'all_best',
      render_policy: 'top_n',
      render_top_n: 1,
      hermes_reasoning: 'high',
      subtitle_style: 'karaoke',
      show_hook_banner: true,
      target_count: 6,
    });
    updateJob(db, bundle.job.id, { status: 'done', current_stage: 'package', duration_sec: 180, video_width: 1920, video_height: 1080 });
    updateStage(db, bundle.job.id, 'score', { status: 'done' });
    replaceTranscript(db, bundle.job.id, [
      {
        start_sec: 8, end_sec: 16, text: 'Wait for this setup into a wild clutch!',
        words: [
          { start: 8.0, end: 8.4, word: 'Wait', probability: 0.98 },
          { start: 8.4, end: 8.7, word: ' for', probability: 0.95 },
          { start: 8.7, end: 9.1, word: ' this', probability: 0.9 },
          { start: 9.1, end: 9.6, word: ' setup', probability: 0.88 },
          { start: 9.6, end: 10.2, word: ' into', probability: 0.85 },
          { start: 10.2, end: 10.9, word: ' a', probability: 0.82 },
          { start: 10.9, end: 11.8, word: ' wild', probability: 0.78 },
          { start: 11.8, end: 13.5, word: ' clutch!', probability: 0.42 },
        ],
      },
      { start_sec: 45, end_sec: 55, text: 'No way everyone saw that reaction!' },
    ]);
    const uiClips = replaceClips(db, bundle.job.id, [
      {
        start_sec: 8, end_sec: 22, duration_sec: 14, start_label: '0:08', end_label: '0:22',
        hook: 'Insane clutch setup', caption: 'Watch this', excerpt: 'Wait for this setup into a wild clutch!',
        rationale: '[Audio +2.8σ] Strong opening clutch', tags: ['clutch_play'],
        score: 88, base_score: 84, feedback_boost: 4, render_status: 'not_rendered',
      },
      {
        start_sec: 45, end_sec: 55, duration_sec: 10, start_label: '0:45', end_label: '0:55',
        hook: 'Wild reaction payoff', caption: 'Unbelievable', excerpt: 'No way everyone saw that reaction!',
        rationale: '[Audio +2.4σ] Peak reaction', tags: ['reaction'],
        score: 82, base_score: 82, feedback_boost: 0, render_status: 'failed', error_message: 'Transient encode error',
      },
    ]);
    db.prepare('UPDATE clips SET render_check_json = ? WHERE id = ?').run(
      JSON.stringify({ qualityWarnings: ['mostly black frames (4.0s of 10.0s)'] }),
      uiClips[0].id,
    );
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

    // Seed a paused job to verify interactive Play/Pause controls across Dashboard & JobDetail
    const pausedBundle = createJobRecord(db, {
      source_type: 'url',
      stream_url: 'https://example.com/marathon-vod.mp4',
      title: 'UI Paused VOD',
      preset: 'podcast',
      reframe_mode: 'dynamic_crop',
      source_quality: '480',
      target_count: 6,
    });
    updateJob(db, pausedBundle.job.id, { status: 'paused', current_stage: 'transcribe' });
    updateStage(db, pausedBundle.job.id, 'ingest', { status: 'done' });
    updateStage(db, pausedBundle.job.id, 'transcribe', { status: 'paused', progress: 42, note: 'Transcribing (base): 36% · ETA 5m (paused)' });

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
    assert.ok(dashText.includes('UI Paused VOD') && dashText.includes('paused · transcribe') && dashText.includes('Play'));

    // 2. New Job (/new) - check dynamic options, model reasoning toggler, & 480p/360p URL presets
    await cdp.send('Page.navigate', { url: `${base}/new` });
    const newText = await waitForText(cdp, 'Split cam 9:16');
    assert.ok(newText.includes('Karaoke highlight'));
    assert.ok(newText.includes('Hermes selection depth'));
    assert.ok(newText.toLowerCase().includes('supported by '));
    assert.ok(newText.includes('All probable best reels'));
    assert.ok(newText.includes('Disk estimate:'));
    await cdp.send('Runtime.evaluate', {
      expression: 'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Permitted VOD URL"))?.click()',
    });
    const urlText = await waitForText(cdp, '480p Marathon');
    assert.ok(urlText.includes('360p Ultra-Fast'));

    // Verify checking URL ownership permission submits cleanly instead of triggering backend authorized error
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const setVal = (el, v) => {
          const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          d.set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(document.querySelector('input[placeholder="https://..."]'), 'https://example.com/auth-check.mp4');
        setVal(document.querySelector('input[placeholder*="Product demo"]'), 'UI Auth URL Job');
        const permLabel = Array.from(document.querySelectorAll('label')).find(l => l.textContent.includes('explicit permission'));
        permLabel?.querySelector('input[type="checkbox"]')?.click();
        document.querySelector('button[type="submit"]')?.click();
      })()`,
    });
    const createdJobText = await waitForText(cdp, 'UI Auth URL Job');
    assert.ok(!createdJobText.includes('Please confirm you own or have permission'), 'Authorized URL submit should not fail validation');
    assert.ok(createdJobText.includes('7 stages'));

    // 2b. Paused Job Detail - verify Resume job button toggles cleanly to queued/Pause
    await cdp.send('Page.navigate', { url: `${base}/jobs/${pausedBundle.job.id}` });
    const pausedDetail = await waitForText(cdp, 'Resume job');
    assert.ok(pausedDetail.includes('42%') && pausedDetail.includes('paused'));
    await cdp.send('Runtime.evaluate', {
      expression: 'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Resume job"))?.click()',
    });
    await waitForText(cdp, 'Pause');

    // 3. Job Detail (/jobs/:id) - check ExcitementTimeline, On-demand recovery controls, Trim Controls, and clickable manual clip add
    await cdp.send('Page.navigate', { url: `${base}/jobs/${bundle.job.id}` });
    const detailText = await waitForText(cdp, 'Peak & Signal Timeline');
    assert.ok(detailText.includes('Candidate Clips (2)'));
    assert.ok(detailText.includes('Quality warning') && detailText.includes('mostly black frames'));
    assert.ok(detailText.includes('HORIZONTAL CROP FOCUS'));
    assert.ok(detailText.includes('Retry failed (1)') && detailText.includes('On-demand (2)'));
    assert.ok(detailText.includes('Retry render') && detailText.includes('Preview raw segment'));
    assert.ok(detailText.includes('Score spread:') && detailText.includes('Timeline coverage:'));
    await waitForText(cdp, 'Storage & Reconciliation');
    assert.ok(detailText.includes('Re-run Hermes AI') && detailText.includes('Apply feedback weights') && detailText.includes('Re-run from here'));
    assert.ok(detailText.includes('mean word confidence') && detailText.includes('low-confidence'));
    assert.ok(detailText.includes('% overall') && detailText.includes('0%'));
    assert.ok(detailText.toLowerCase().includes('start (s)') && detailText.toLowerCase().includes('end (s)'));

    await cdp.send('Runtime.evaluate', {
      expression: 'Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("Add clip at window"))?.click()',
    });
    const afterManualText = await waitForText(cdp, 'Candidate Clips (3)');
    assert.ok(afterManualText.includes('Added manual clip'));

    // 4. Hermes Agent (/hermes)
    await cdp.send('Page.navigate', { url: `${base}/hermes` });
    const hermesText = await waitForText(cdp, 'Learned heuristics');
    assert.ok(hermesText.includes('Untrained seed weights'));

    // 5. System Diagnostics (/setup) - verify Whisper runtime, adaptive hardware, & global storage footprint
    await cdp.send('Page.navigate', { url: `${base}/setup` });
    const setupText = await waitForText(cdp, 'Local faster-whisper (.venv)');
    assert.ok(setupText.includes('CPU int8') || setupText.includes('CUDA GPU'));
    assert.ok(setupText.includes('Adaptive CPU + GPU + RAM'));
    await waitForText(cdp, 'Storage & Disk Footprint');

    // 6. Social Accounts (/social) & Publish Queue (/publish)
    await cdp.send('Page.navigate', { url: `${base}/social` });
    const socialText = await waitForText(cdp, 'Connected Accounts');
    assert.ok(socialText.includes('YouTube Shorts') && socialText.includes('Privacy safety lock'));
    assert.ok(socialText.includes('OAuth & .env Setup Checklist'));

    await cdp.send('Page.navigate', { url: `${base}/publish` });
    const pubText = await waitForText(cdp, 'Publish Queue');
    assert.ok((pubText.includes('Global pause') || pubText.includes('Resume fleet')) && pubText.includes('Sync stats'));

    // 7. Multi-viewport layout checks: zero horizontal overflow across 1440px, 768px, 390px + mobile nav & ClipCard badge clearance
    const viewports = [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'tablet', width: 768, height: 900 },
      { name: 'mobile', width: 390, height: 844 },
    ];
    const routes = [
      { path: '/', marker: 'Turn a video or stream' },
      { path: '/new', marker: 'New clip batch job' },
      { path: `/jobs/${bundle.job.id}`, marker: 'Candidate Clips' },
      { path: '/hermes', marker: 'Learned heuristics' },
      { path: '/watched-channels', marker: 'Watched Channels' },
      { path: '/team', marker: 'Team & Access Settings' },
      { path: '/library', marker: 'Team Asset Library' },
      { path: '/setup', marker: 'System & Pipeline Status' },
      { path: '/social', marker: 'Connected Accounts' },
      { path: '/publish', marker: 'Publish Queue' },
    ];
    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.width < 768,
      });
      for (const route of routes) {
        await cdp.send('Page.navigate', { url: `${base}${route.path}` });
        await waitForText(cdp, route.marker);
        const evalRes = await cdp.send('Runtime.evaluate', {
          expression: `(() => {
            const overflow = document.documentElement.scrollWidth - window.innerWidth;
            const culprits = overflow > 1
              ? Array.from(document.querySelectorAll('body *'))
                  .filter(el => el.getBoundingClientRect().right > window.innerWidth + 1)
                  .slice(0, 5)
                  .map(el => el.tagName + '.' + String(el.className || '').slice(0, 40) + '@' + Math.round(el.getBoundingClientRect().right))
              : [];
            const mobNav = document.querySelector('[aria-label="Compact navigation"]');
            const mobH = mobNav ? mobNav.getBoundingClientRect().height : 0;
            const cards = Array.from(document.querySelectorAll('svg[viewBox="0 0 48 48"]')).map(ring => {
              const pane = ring.closest('.overflow-hidden');
              const ringRect = ring.getBoundingClientRect();
              const topBar = pane?.querySelector('.left-3.right-16')?.getBoundingClientRect();
              const bodyBox = pane?.querySelector('.my-auto')?.getBoundingClientRect();
              return {
                ringLeft: ringRect.left,
                barRight: topBar ? topBar.right : 0,
                barBottom: topBar ? topBar.bottom : 0,
                bodyTop: bodyBox ? bodyBox.top : 99999,
              };
            });
            return { overflow, culprits, mobH, cards };
          })()`,
          returnByValue: true,
        });
        const metrics = evalRes?.result?.value;
        assert.ok(metrics.overflow <= 1, `${vp.name} ${route.path} overflowed horizontally by ${metrics.overflow}px (${metrics.culprits.join(', ')})`);
        if (vp.width < 1024) {
          assert.ok(metrics.mobH >= 24, `Compact navigation must be visible at ${vp.width}px on ${route.path}`);
        }
        for (const c of metrics.cards) {
          assert.ok(c.barRight <= c.ringLeft + 1, `${vp.name} ClipCard top chip collided with ScoreRing (${c.barRight} > ${c.ringLeft})`);
          assert.ok(c.bodyTop >= c.barBottom - 1, `${vp.name} ClipCard overlay text collided with top badge (${c.bodyTop} < ${c.barBottom})`);
        }
      }
    }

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
