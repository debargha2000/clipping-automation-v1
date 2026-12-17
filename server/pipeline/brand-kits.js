import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDirs } from '../paths.js';

const POSITIONS = new Set(['tr', 'tl', 'br', 'bl']);
const VALID_EXTS = {
  logo: new Set(['.png', '.webp']),
  font: new Set(['.ttf', '.otf']),
  intro: new Set(['.mp4', '.mov', '.webm']),
  outro: new Set(['.mp4', '.mov', '.webm']),
};

function normalizeAssColor(val, fallback = '&H003DFFC6') {
  const s = String(val || '').trim();
  if (/^&H[0-9A-Fa-f]{8}$/.test(s)) return s.toUpperCase();
  const hex = s.match(/^#?([0-9A-Fa-f]{6})$/);
  if (hex) {
    const r = hex[1].slice(0, 2);
    const g = hex[1].slice(2, 4);
    const b = hex[1].slice(4, 6);
    return `&H00${b}${g}${r}`.toUpperCase();
  }
  return fallback;
}

export function listBrandKits(db) {
  return db.prepare('SELECT * FROM brand_kits ORDER BY created_at DESC').all();
}

export function getBrandKit(db, id) {
  return id ? db.prepare('SELECT * FROM brand_kits WHERE id = ?').get(id) || null : null;
}

export function createBrandKit(db, {
  name,
  fontName = 'Arial',
  primaryColor = '&H003DFFC6',
  secondaryColor = '&H00FFFFFF',
  watermarkPosition = 'tr',
  watermarkOpacity = 0.85,
} = {}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const pos = POSITIONS.has(watermarkPosition) ? watermarkPosition : 'tr';
  const op = Math.max(0.05, Math.min(1, Number(watermarkOpacity) || 0.85));
  db.prepare(`
    INSERT INTO brand_kits (id, name, font_name, primary_color, secondary_color, watermark_position, watermark_opacity, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    String(name || 'Brand Kit').trim().slice(0, 80) || 'Brand Kit',
    String(fontName || 'Arial').replace(/[,\r\n]/g, '').slice(0, 60) || 'Arial',
    normalizeAssColor(primaryColor, '&H003DFFC6'),
    normalizeAssColor(secondaryColor, '&H00FFFFFF'),
    pos,
    op,
    now,
    now
  );
  return getBrandKit(db, id);
}

export function saveBrandKitAsset(db, kitId, kind, originalFilename, buffer, { dataDir = null } = {}) {
  const kit = getBrandKit(db, kitId);
  if (!kit) throw new Error(`Brand kit not found: ${kitId}`);
  const allowed = VALID_EXTS[kind];
  if (!allowed) throw new Error(`Unsupported brand asset kind: ${kind}`);
  const ext = path.extname(String(originalFilename || '')).toLowerCase();
  if (!allowed.has(ext)) throw new Error(`Invalid file extension "${ext}" for ${kind}`);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Asset payload is empty');

  const root = path.join(dataDir || getDataDirs().dataDir, 'brand-kits', kitId);
  fs.mkdirSync(root, { recursive: true });
  const dest = path.join(root, `${kind}${ext}`);
  fs.writeFileSync(dest, buffer);

  const col = `${kind}_path`;
  db.prepare(`UPDATE brand_kits SET ${col} = ?, updated_at = ? WHERE id = ?`).run(dest, new Date().toISOString(), kitId);
  return getBrandKit(db, kitId);
}

export function deleteBrandKit(db, id, { dataDir = null } = {}) {
  db.prepare('UPDATE jobs SET brand_kit_id = NULL WHERE brand_kit_id = ?').run(id);
  const changed = db.prepare('DELETE FROM brand_kits WHERE id = ?').run(id).changes > 0;
  if (changed) {
    try { fs.rmSync(path.join(dataDir || getDataDirs().dataDir, 'brand-kits', id), { recursive: true, force: true }); } catch {}
  }
  return changed;
}

export function resolveActiveBrandKit(db, kitId) {
  const kit = getBrandKit(db, kitId);
  if (!kit) return null;
  const check = p => (p && fs.existsSync(p) ? p : null);
  return {
    ...kit,
    logo_path: check(kit.logo_path),
    font_path: check(kit.font_path),
    intro_path: check(kit.intro_path),
    outro_path: check(kit.outro_path),
    fonts_dir: kit.font_path && fs.existsSync(kit.font_path) ? path.dirname(kit.font_path) : null,
  };
}
