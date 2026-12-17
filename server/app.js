import http from 'node:http';
import path from 'node:path';
import { getConfig } from './config.js';
import { getDb } from './db/connection.js';
import { logger } from './infra/logger.js';
import { recordHttpMetric } from './infra/metrics.js';
import { createTraceContext, formatTraceparent, recordTraceSpan, withTraceContext } from './infra/trace.js';
import { attachWebhookBridge } from './infra/webhooks.js';
import { attachWatchChannelScheduler } from './infra/watch-channels.js';
import { attachPushEventBridge } from './social/push.js';
import { handleObservabilityRoutes } from './http/routes/webhooks.js';
import { handleWatchChannelRoutes } from './http/routes/watch-channels.js';
import { handleGrowthRoutes } from './http/routes/growth.js';
import { handleWorkspaceRoutes } from './http/routes/workspaces.js';
import { handleStudioRoutes } from './http/routes/studio.js';
import { handleMcpHttpRoute } from './mcp/transport-http.js';
import { handleOAuth21McpRoutes } from './mcp/oauth21.js';
import { PROJECT_ROOT, ensureDataDirs } from './paths.js';
import { sendJson, serveStaticDist } from './http/io.js';
import { isHttpError } from './http/errors.js';
import { createRenderCoordinator } from './http/render-coordinator.js';
import { createRateLimiter } from './http/rate-limit.js';
import { applySecurityAndCors } from './http/security.js';
import { handleClipRoutes } from './http/routes/clips.js';
import { handleDiagnosticRoutes } from './http/routes/diagnostics.js';
import { handleHermesRoutes } from './http/routes/hermes.js';
import { handleJobRoutes } from './http/routes/jobs.js';
import { handlePublishRoutes } from './http/routes/social-publish.js';
import { handleSocialRoutes } from './http/routes/social.js';
import { handleStorageRoutes } from './http/routes/storage.js';
import { handleSystemRoutes } from './http/routes/system.js';

export function createApp({ dbPath = null, disableWorker = false, distDir = null, db: providedDb = null } = {}) {
  const db = providedDb || getDb(dbPath);
  const dirs = ensureDataDirs();
  const staticDist = distDir || path.join(PROJECT_ROOT, 'dist');
  const coordinator = createRenderCoordinator({ db, dirs });
  const rateLimiter = createRateLimiter({ maxPerWindow: getConfig().server.rateLimitRpm });
  const stopWebhookBridge = disableWorker ? () => {} : attachWebhookBridge(db);
  const stopWatchScheduler = disableWorker ? () => {} : attachWatchChannelScheduler(db);
  const stopPushBridge = disableWorker ? () => {} : attachPushEventBridge(db);

  const server = http.createServer((req, res) => {
    const reqStart = Date.now();
    const traceCtx = createTraceContext({
      incomingTraceparent: req.headers.traceparent,
      tracestate: req.headers.tracestate,
    });
    res.setHeader('traceparent', formatTraceparent(traceCtx));
    void withTraceContext(traceCtx, async () => {
    res.once('finish', () => {
      const ms = Date.now() - reqStart;
      recordHttpMetric(req.method, res.statusCode, ms);
      recordTraceSpan({ name: `${req.method} ${req.url?.split('?')[0] || '/'}`, statusCode: res.statusCode, durationMs: ms });
    });
    let reqUrl;
    let pathname;
    try {
      reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      sendJson(res, 400, { error: 'Malformed request URL' });
      return;
    }

    if (applySecurityAndCors(req, res, pathname, { rateLimiter, reqUrl, db })) return;

    try {
      const ctx = { req, res, reqUrl, pathname, db, dirs, disableWorker, coordinator };

      if (await handleOAuth21McpRoutes(ctx)) return;
      if (await handleWorkspaceRoutes(ctx)) return;
      if (await handleWatchChannelRoutes(ctx)) return;
      if (await handleGrowthRoutes(ctx)) return;
      if (await handleJobRoutes(ctx)) return;
      if (await handleClipRoutes(ctx)) return;
      if (await handleStudioRoutes(ctx)) return;
      if (await handleSocialRoutes(ctx)) return;
      if (await handlePublishRoutes(ctx)) return;
      if (await handleStorageRoutes(ctx)) return;
      if (await handleDiagnosticRoutes(ctx)) return;
      if (await handleHermesRoutes(ctx)) return;
      if (await handleSystemRoutes(ctx)) return;
      if (await handleObservabilityRoutes(ctx)) return;
      if (await handleMcpHttpRoute(ctx)) return;

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: `Unknown API route: ${req.method} ${pathname}` });
        return;
      }

      if (serveStaticDist(req, res, pathname, staticDist)) return;

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!isHttpError(err)) logger.error('http', 'Unhandled HTTP error', { err });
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
  });
  server.coordinator = coordinator;
  server.on('close', () => { stopWatchScheduler(); stopPushBridge(); stopWebhookBridge(); coordinator.dispose(); });
  return server;
}
