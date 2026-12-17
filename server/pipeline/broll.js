import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { assertPublicSourceUrl } from '../infra/url-guard.js';
import { getDataDirs } from '../paths.js';
import { probeMedia } from './probe.js';
import { embedBrollAsset, embedTextClip, scoreAssetSemanticAndTags } from './broll-embeddings.js';

function tokenize(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
}

export function listBrollAssets(db, query = '') {
  const rows = db.prepare('SELECT * FROM broll_assets ORDER BY created_at DESC').all().map(r => ({
    ...r,
    tags: (() => { try { return JSON.parse(r.tags_json || '[]'); } catch { return []; } })(),
  }));
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return rows;
  return rows.filter(r => {
    const hay = `${r.title} ${r.tags.join(' ')}`.toLowerCase();
    return qTokens.some(t => hay.includes(t));
  });
}

export async function searchBrollSemantic(db, query = '') {
  const rows = listBrollAssets(db);
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return rows;
  const qVec = await embedTextClip(cleanQ);
  return rows
    .map(r => ({ ...r, semantic: scoreAssetSemanticAndTags(r, qVec, cleanQ) }))
    .sort((a, b) => b.semantic.combinedScore - a.semantic.combinedScore);
}

export async function registerBrollAsset(db, { title, tags = [], sourceProvider = 'local', remoteUrl = null, localPath }) {
  const resolved = path.resolve(String(localPath));
  if (!fs.existsSync(resolved)) throw new Error(`B-roll asset file not found: ${resolved}`);
  let durationSec = 0;
  let width = 1080;
  let height = 1920;
  try {
    const meta = await probeMedia(resolved);
    durationSec = Number(meta.durationSec) || 0;
    width = Number(meta.width) || 1080;
    height = Number(meta.height) || 1920;
  } catch {}
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanTags = Array.isArray(tags) ? tags.map(t => String(t).trim().toLowerCase()).filter(Boolean) : [];
  const metaText = `${String(title || path.basename(resolved))} ${cleanTags.join(' ')}`;
  const emb = await embedBrollAsset(resolved, metaText).catch(() => null);
  db.prepare(`
    INSERT INTO broll_assets (id, title, tags_json, source_provider, remote_url, local_path, duration_sec, width, height, embedding_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, String(title || path.basename(resolved)).slice(0, 120), JSON.stringify(cleanTags), sourceProvider, remoteUrl, resolved, durationSec, width, height, emb ? JSON.stringify(emb) : null, now);
  return db.prepare('SELECT * FROM broll_assets WHERE id = ?').get(id);
}

export async function downloadBrollToLibrary(db, { url, title, tags = [], fetchFn = fetch, dataDir = null } = {}) {
  await assertPublicSourceUrl(url, { allowPrivate: getConfig().server.allowPrivateUrls });
  const res = await fetchFn(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Failed downloading B-roll (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const dir = path.join(dataDir || getDataDirs().dataDir, 'broll');
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${crypto.randomUUID()}.mp4`);
  fs.writeFileSync(filePath, buf);
  return registerBrollAsset(db, { title: title || 'Stock B-Roll', tags, sourceProvider: 'stock', remoteUrl: url, localPath: filePath });
}

export function listClipOverlays(db, clipId) {
  return db.prepare(`
    SELECT o.*, a.title AS asset_title, a.local_path, a.duration_sec AS asset_duration_sec
    FROM clip_overlays o
    JOIN broll_assets a ON a.id = o.asset_id
    WHERE o.clip_id = ?
    ORDER BY o.start_sec ASC
  `).all(clipId).filter(o => o.local_path && fs.existsSync(o.local_path));
}

export function addClipOverlay(db, { clipId, assetId, startSec, endSec, mode = 'cutaway', opacity = 1.0 }) {
  const s = Math.max(0, Number(startSec) || 0);
  const e = Math.max(s + 0.3, Number(endSec) || s + 2);
  const m = mode === 'pip' ? 'pip' : 'cutaway';
  const op = Math.max(0.1, Math.min(1, Number(opacity) || 1));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO clip_overlays (id, clip_id, asset_id, start_sec, end_sec, mode, opacity, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, clipId, assetId, Number(s.toFixed(2)), Number(e.toFixed(2)), m, op, now);
  return db.prepare('SELECT * FROM clip_overlays WHERE id = ?').get(id);
}

export function deleteClipOverlay(db, clipId, overlayId) {
  return db.prepare('DELETE FROM clip_overlays WHERE id = ? AND clip_id = ?').run(overlayId, clipId).changes > 0;
}
