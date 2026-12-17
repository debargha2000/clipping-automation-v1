import crypto from 'node:crypto';
import { getJobBundle } from '../../db/repositories.js';
import { dispatchCloudBurstRender } from '../../mcp/tools-cloud.js';
import { dubClipMultilingual } from '../../pipeline/tts.js';
import { fetchPluginRegistry, installPluginFromRegistry } from '../../plugins/registry.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';
import { readJsonBody, sendJson } from '../io.js';
import { requireClip } from '../validators.js';

export async function handleGrowthRoutes({ req, res, pathname, reqUrl, db, dirs, reqUser = null }) {
  const dubMatch = pathname.match(/^\/api\/clips\/([^/]+)\/dub$/);
  if (dubMatch && req.method === 'POST') {
    const clip = requireClip(db, dubMatch[1]);
    const body = await readJsonBody(req);
    const bundle = getJobBundle(db, clip.job_id, { includeClips: false, includeRuns: false });
    try {
      const result = await dubClipMultilingual(db, {
        clip,
        transcript: bundle?.transcript || [],
        targetLanguage: body.target_language || 'es',
        dualAudio: Boolean(body.dual_audio),
        jobsDir: dirs.jobsDir,
      });
      sendJson(res, 201, result);
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/cloud/burst' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      sendJson(res, 202, await dispatchCloudBurstRender(body));
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/plugins/registry' && req.method === 'GET') {
    try {
      sendJson(res, 200, await fetchPluginRegistry());
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/plugins/install' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body?.name) throw new BadRequestError('name is required');
    try {
      sendJson(res, 201, await installPluginFromRegistry({ nameVersion: body.name }));
    } catch (err) {
      throw new BadRequestError(err.message);
    }
    return true;
  }

  if (pathname === '/api/api-keys' && req.method === 'GET') {
    const wsId = reqUrl.searchParams.get('workspace_id');
    const keys = wsId
      ? db.prepare('SELECT id, user_id, workspace_id, name, key_prefix, role, last_used_at, created_at FROM api_keys WHERE workspace_id = ? ORDER BY created_at DESC').all(wsId)
      : db.prepare('SELECT id, user_id, workspace_id, name, key_prefix, role, last_used_at, created_at FROM api_keys ORDER BY created_at DESC').all();
    sendJson(res, 200, { keys });
    return true;
  }

  if (pathname === '/api/api-keys' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const name = String(body.name || 'API Key').trim().slice(0, 80);
    const role = ['owner', 'editor', 'publisher', 'viewer'].includes(body.role) ? body.role : 'editor';
    const rawToken = `csk_${crypto.randomBytes(20).toString('hex')}`;
    const keyHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const userId = reqUser?.id || 'local-operator';
    db.prepare(`
      INSERT INTO api_keys (id, user_id, workspace_id, name, key_prefix, key_hash, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, body.workspace_id || null, name, rawToken.slice(0, 10), keyHash, role, now);
    sendJson(res, 201, {
      key: db.prepare('SELECT id, user_id, workspace_id, name, key_prefix, role, created_at FROM api_keys WHERE id = ?').get(id),
      token: rawToken,
    });
    return true;
  }

  const keyDel = pathname.match(/^\/api\/api-keys\/([^/]+)$/);
  if (keyDel && req.method === 'DELETE') {
    const del = db.prepare('DELETE FROM api_keys WHERE id = ?').run(keyDel[1]);
    if (del.changes === 0) throw new NotFoundError('API key not found');
    sendJson(res, 200, { deleted: true, id: keyDel[1] });
    return true;
  }

  const wsMemMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/members$/);
  if (wsMemMatch && req.method === 'GET') {
    const rows = db.prepare(`
      SELECT wm.workspace_id, wm.user_id, wm.role, wm.created_at, u.email, u.name
      FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ?
    `).all(wsMemMatch[1]);
    sendJson(res, 200, { members: rows });
    return true;
  }
  if (wsMemMatch && req.method === 'PATCH') {
    if (reqUser && reqUser.role !== 'owner') throw new ForbiddenError('Owner role required');
    const body = await readJsonBody(req);
    const role = ['owner', 'editor', 'publisher', 'viewer'].includes(body.role) ? body.role : null;
    if (!body.user_id || !role) throw new BadRequestError('user_id and valid role are required');
    db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, wsMemMatch[1], body.user_id);
    sendJson(res, 200, { ok: true, workspace_id: wsMemMatch[1], user_id: body.user_id, role });
    return true;
  }

  return false;
}
