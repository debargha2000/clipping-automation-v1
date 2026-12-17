import crypto from 'node:crypto';
import { getConfig } from '../config.js';

const ROLE_RANK = { viewer: 1, publisher: 2, editor: 2, owner: 3 };
const VALID_ROLES = new Set(['owner', 'editor', 'publisher', 'viewer']);

function hashPassword(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const dk = crypto.scryptSync(String(password), saltHex, 32).toString('hex');
  return `scrypt:${saltHex}:${dk}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const actual = Buffer.from(crypto.scryptSync(String(password), parts[1], 32).toString('hex'), 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function hashSessionToken(tok) {
  return crypto.createHash('sha256').update(String(tok || '')).digest('hex');
}

function parseCookieToken(req, name = 'clipsmith_sid') {
  const raw = String(req?.headers?.cookie || '');
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

export function registerUser(db, { email, name, password, role = 'editor' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('Valid email is required');
  if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters');
  const existingUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const assignedRole = existingUsers === 0 ? 'owner' : (ROLE_RANK[role] ? role : 'editor');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, cleanEmail, String(name || cleanEmail.split('@')[0]).slice(0, 80), hashPassword(password), assignedRole, now);
  return { id, email: cleanEmail, name: String(name || cleanEmail.split('@')[0]).slice(0, 80), role: assignedRole, created_at: now };
}

export function loginUser(db, { email, password }) {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim().toLowerCase());
  if (!row || !verifyPassword(password, row.password_hash)) throw new Error('Invalid email or password');
  const token = crypto.randomBytes(24).toString('base64url');
  const sid = crypto.randomUUID();
  const now = new Date();
  const exp = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(sid, row.id, hashSessionToken(token), exp, now.toISOString());
  return {
    token,
    user: { id: row.id, email: row.email, name: row.name, role: row.role },
    expiresAt: exp,
  };
}

export function resolveRequestUser(db, req) {
  if (!getConfig().server.multiUser) {
    return { id: 'local-owner', email: 'local@clipsmith', name: 'Local Owner', role: 'owner', multiUser: false };
  }
  const tok = parseCookieToken(req) || (String(req?.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim() || null);
  if (!tok) return null;
  const row = db.prepare(`
    SELECT u.id, u.email, u.name, u.role, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(hashSessionToken(tok));
  if (!row || (row.expires_at && row.expires_at < new Date().toISOString())) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, multiUser: true };
}

export function hasRbacAccess(user, pathname, method) {
  if (!user || !user.multiUser) return true;
  if (user.role === 'owner') return true;
  if (method === 'GET' || method === 'HEAD') return VALID_ROLES.has(user.role);
  if (pathname.startsWith('/api/clips/') && pathname.endsWith('/comments')) return VALID_ROLES.has(user.role);
  if (pathname.startsWith('/api/workspaces') || pathname.startsWith('/api/audit-logs')) return false;
  if (pathname.startsWith('/api/social/') || pathname.includes('/publish')) return user.role === 'publisher';
  return user.role === 'editor' || user.role === 'publisher';
}

export function recordAuditLog(db, { userId = null, workspaceId = null, action, resourceType, resourceId = null, meta = {} }) {
  try {
    db.prepare(`
      INSERT INTO audit_logs (id, user_id, workspace_id, action, resource_type, resource_id, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), userId, workspaceId, String(action), String(resourceType), resourceId, JSON.stringify(meta || {}), new Date().toISOString());
  } catch {}
}
