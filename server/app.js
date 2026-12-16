import http from 'node:http';
import path from 'node:path';
import { getDb } from './db/connection.js';
import { PROJECT_ROOT, ensureDataDirs } from './paths.js';
import { sendJson, serveStaticDist } from './http/io.js';
import { isHttpError } from './http/errors.js';
import { createRenderCoordinator } from './http/render-coordinator.js';
import { applySecurityAndCors } from './http/security.js';
import { handleClipRoutes } from './http/routes/clips.js';
import { handleDiagnosticRoutes } from './http/routes/diagnostics.js';
import { handleHermesRoutes } from './http/routes/hermes.js';
import { handleJobRoutes } from './http/routes/jobs.js';
import { handlePublishRoutes } from './http/routes/social-publish.js';
import { handleSocialRoutes } from './http/routes/social.js';
import { handleStorageRoutes } from './http/routes/storage.js';
import { handleSystemRoutes } from './http/routes/system.js';

export function createApp({ dbPath = null, disableWorker = false, distDir = null } = {}) {
  const db = getDb(dbPath);
  const dirs = ensureDataDirs();
  const staticDist = distDir || path.join(PROJECT_ROOT, 'dist');
  const coordinator = createRenderCoordinator({ db, dirs });

  const server = http.createServer(async (req, res) => {
    let reqUrl;
    let pathname;
    try {
      reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL' });
      return;
    }

    if (applySecurityAndCors(req, res, pathname)) return;

    try {
      const ctx = { req, res, reqUrl, pathname, db, dirs, disableWorker, coordinator };

      if (await handleJobRoutes(ctx)) return;
      if (await handleClipRoutes(ctx)) return;
      if (await handleSocialRoutes(ctx)) return;
      if (await handlePublishRoutes(ctx)) return;
      if (await handleStorageRoutes(ctx)) return;
      if (await handleDiagnosticRoutes(ctx)) return;
      if (await handleHermesRoutes(ctx)) return;
      if (await handleSystemRoutes(ctx)) return;

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `Unknown API route: ${req.method} ${pathname}` });
        return;
      }

      if (serveStaticDist(req, res, pathname, staticDist)) return;

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!isHttpError(err)) console.error('Server error:', err);
      try {
        if (!res.headersSent && !res.destroyed) {
          const status = isHttpError(err) ? err.statusCode : 500;
          const payload = { error: err?.message || 'Internal server error' };
          if (err?.code) payload.code = err.code;
          sendJson(res, status, payload);
        } else if (!res.writableEnded) {
          res.end();
        }
      } catch {}
    }
  });
  server.coordinator = coordinator;
  server.on('close', () => coordinator.dispose());
  return server;
}
