import crypto from 'node:crypto';
import { getConfig } from '../../config.js';
import { upsertSocialAccount } from '../../db/repositories.js';
import {
  hasRbacAccess,
  loginUser,
  recordAuditLog,
  registerUser,
  resolveRequestUser,
} from '../../infra/auth.js';
import { authenticateBlueskyAppPassword } from '../../social/oauth-providers-extra.js';
import { dispatchPushNotification, getPublicVapidKey, savePushSubscription } from '../../social/push.js';
import { storeAccountTokens } from '../../social/vault.js';
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireClip } from '../validators.js';
import { handleSsoRoutes } from './sso.js';

export async function handleWorkspaceRoutes({ req, res, pathname, reqUrl, db }) {
  if (await handleSsoRoutes({ req, res, pathname, reqUrl, db })) return true;

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      const user = registerUser(db, { email: body.email, name: body.name, password: body.password, role: body.role });
      recordAuditLog(db, { userId: user.id, action: 'user:register', resourceType: 'user', resourceId: user.id });
      sendJson(res, 201, { user });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      const out = loginUser(db, { email: body.email, password: body.password });
      res.setHeader('Set-Cookie', `clipsmith_sid=${encodeURIComponent(out.token)}; HttpOnly; Path=/; SameSite=Lax`);
      sendJson(res, 200, { user: out.user, expiresAt: out.expiresAt });
    } catch (err) {
      throw new UnauthorizedError(err.message);
    }
    return true;
  }

  const reqUser = resolveRequestUser(db, req);
  if (getConfig().server.multiUser && pathname.startsWith('/api/') && !pathname.startsWith('/api/auth/') && pathname !== '/api/health') {
    if (!reqUser) throw new UnauthorizedError('Authentication required in multi-user mode.');
    if (!hasRbacAccess(reqUser, pathname, req.method)) throw new ForbiddenError('Insufficient workspace role.');
  }

  if (pathname === '/api/workspaces' && req.method === 'GET') {
    const rows = db.prepare('SELECT * FROM workspaces ORDER BY created_at DESC').all();
    sendJson(res, 200, { workspaces: rows });
    return true;
  }

  if (pathname === '/api/workspaces' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) throw new BadRequestError('Workspace name is required');
    let ownerId = body.owner_id || reqUser?.id;
    if (!ownerId || ownerId === 'local-owner') {
      const first = db.prepare('SELECT id FROM users LIMIT 1').get();
      ownerId = first?.id || registerUser(db, { email: 'owner@clipsmith.local', name: 'Owner', password: crypto.randomBytes(12).toString('hex') }).id;
    }
    const id = crypto.randomUUID();
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${id.slice(0, 6)}`;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO workspaces (id, name, slug, owner_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, slug, ownerId, now);
    db.prepare('INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').run(id, ownerId, 'owner', now);
    recordAuditLog(db, { userId: reqUser?.id, workspaceId: id, action: 'workspace:create', resourceType: 'workspace', resourceId: id });
    sendJson(res, 201, db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id));
    return true;
  }

  const memMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/members$/);
  if (memMatch && req.method === 'POST') {
    const body = await readJsonBody(req);
    const ws = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(memMatch[1]);
    if (!ws) throw new NotFoundError('Workspace not found');
    if (!body.user_id) throw new BadRequestError('user_id is required');
    const role = ['owner', 'editor', 'publisher', 'viewer'].includes(body.role) ? body.role : 'editor';
    db.prepare('INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
      .run(ws.id, body.user_id, role, new Date().toISOString());
    sendJson(res, 200, { ok: true, workspace_id: ws.id, user_id: body.user_id, role });
    return true;
  }

  const wsAnalyticsMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/analytics$/);
  if (wsAnalyticsMatch && req.method === 'GET') {
    const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(wsAnalyticsMatch[1]);
    if (!ws) throw new NotFoundError('Workspace not found');
    const jobsCount = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE workspace_id = ?').get(ws.id).n;
    const clipsApproved = db.prepare("SELECT COUNT(*) AS n FROM clips c JOIN jobs j ON j.id = c.job_id WHERE j.workspace_id = ? AND c.status = 'approved'").get(ws.id).n;
    const auditEvents = db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE workspace_id = ?').get(ws.id).n;
    const members = db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id = ?').get(ws.id).n;
    sendJson(res, 200, { workspace_id: ws.id, jobs: jobsCount, clips_approved: clipsApproved, members, audit_events: auditEvents });
    return true;
  }

  const wsCompMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/compliance-export$/);
  if (wsCompMatch && req.method === 'GET') {
    const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(wsCompMatch[1]);
    if (!ws) throw new NotFoundError('Workspace not found');
    const members = db.prepare('SELECT workspace_id, user_id, role, created_at FROM workspace_members WHERE workspace_id = ?').all(ws.id);
    const audits = db.prepare('SELECT id, user_id, action, resource_type, resource_id, created_at FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 500').all(ws.id);
    const jobs = db.prepare('SELECT id, title, status, preset, created_at FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC').all(ws.id);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="compliance-${ws.slug}.json"`,
    });
    res.end(JSON.stringify({ exported_at: new Date().toISOString(), workspace: ws, members, jobs, audit_logs: audits }, null, 2));
    return true;
  }

  const cmtMatch = pathname.match(/^\/api\/clips\/([^/]+)\/comments$/);
  if (cmtMatch && req.method === 'GET') {
    const clip = requireClip(db, cmtMatch[1]);
    sendJson(res, 200, { comments: db.prepare('SELECT * FROM clip_comments WHERE clip_id = ? ORDER BY created_at ASC').all(clip.id) });
    return true;
  }
  if (cmtMatch && req.method === 'POST') {
    const clip = requireClip(db, cmtMatch[1]);
    const body = await readJsonBody(req);
    const txt = String(body.body || '').trim().slice(0, 1000);
    if (!txt) throw new BadRequestError('Comment body is required');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO clip_comments (id, clip_id, job_id, user_id, author_name, timestamp_sec, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, clip.id, clip.job_id, reqUser?.id || null, String(body.author_name || reqUser?.name || 'Reviewer').slice(0, 60), Number(body.timestamp_sec) || 0, txt, now);
    sendJson(res, 201, db.prepare('SELECT * FROM clip_comments WHERE id = ?').get(id));
    return true;
  }

  if (pathname === '/api/audit-logs' && req.method === 'GET') {
    const limit = Math.min(200, Math.max(1, Number(reqUrl.searchParams.get('limit')) || 50));
    sendJson(res, 200, { logs: db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?').all(limit) });
    return true;
  }

  if (pathname === '/api/social/accounts/bluesky/connect' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body.identifier || !body.app_password) throw new BadRequestError('identifier and app_password are required');
    const acctData = await authenticateBlueskyAppPassword({ identifier: body.identifier, appPassword: body.app_password, cfg: getConfig().social });
    const acct = upsertSocialAccount(db, acctData);
    storeAccountTokens(db, acct.id, { accessToken: acctData.accessToken, refreshToken: acctData.refreshToken, scopes: acctData.scopes });
    sendJson(res, 201, { account: acct });
    return true;
  }

  if (pathname === '/api/push/vapid' && req.method === 'GET') {
    sendJson(res, 200, { publicKey: getPublicVapidKey() });
    return true;
  }

  if (pathname === '/api/push/subscribe' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      const sub = savePushSubscription(db, { endpoint: body.endpoint, keys: body.keys, userAgent: req.headers['user-agent'] || '' });
      sendJson(res, 201, { subscription: sub });
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/push/test' && req.method === 'POST') {
    sendJson(res, 200, await dispatchPushNotification(db, 'ClipSmith Test', 'Push notifications active.'));
    return true;
  }

  return false;
}
