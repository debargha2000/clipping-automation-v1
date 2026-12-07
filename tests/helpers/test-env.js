import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';
import { closeDb, getDb } from '../../server/db.js';
import { clearBinaryCache } from '../../server/paths.js';

export async function withIsolatedApp(prefix, fn, { disableWorker = true, disableHermes = true, prepareDist = null } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prevDataDir = process.env.CLIPSMITH_DATA_DIR;
  const prevHermesBin = process.env.HERMES_BIN;
  process.env.CLIPSMITH_DATA_DIR = tmpRoot;
  if (disableHermes) process.env.HERMES_BIN = 'none';
  clearBinaryCache();

  const dbPath = path.join(tmpRoot, 'clipsmith.db');
  const distDir = prepareDist ? prepareDist(tmpRoot) : null;

  const app = createApp({ dbPath, disableWorker, distDir });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const db = getDb();

  try {
    await fn({ tmpRoot, dbPath, distDir, server, port, base, db });
  } finally {
    app.coordinator?.dispose?.();
    await app.coordinator?.waitForIdle?.(3000);
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    closeDb();
    if (prevDataDir === undefined) delete process.env.CLIPSMITH_DATA_DIR;
    else process.env.CLIPSMITH_DATA_DIR = prevDataDir;
    if (disableHermes) {
      if (prevHermesBin === undefined) delete process.env.HERMES_BIN;
      else process.env.HERMES_BIN = prevHermesBin;
    }
    clearBinaryCache();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
  }
}

export function rawHttpRequest(port, { method = 'GET', path: p = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
