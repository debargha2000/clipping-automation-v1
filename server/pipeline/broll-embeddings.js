import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-8 ? dot / denom : 0;
}

function fallbackTextEmbeddingJs(text) {
  const vec = new Array(128).fill(0);
  const clean = String(text || '').toLowerCase().trim();
  if (!clean) { vec[0] = 1; return vec; }
  const words = clean.split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) {
    const dig = crypto.createHash('sha256').update(w).digest();
    vec[64 + (dig[0] % 64)] += 1;
    vec[dig[1] % 64] += 0.5;
  }
  const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
  return vec.map(v => Number((v / norm).toFixed(6)));
}

export async function embedTextClip(text) {
  const { python } = resolveBinaries();
  if (python) {
    try {
      const res = await runProcess(python, [path.join(PROJECT_ROOT, 'scripts', 'clip_embed.py'), 'text', String(text || '')], { timeoutMs: 12_000 });
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout.trim());
        if (Array.isArray(parsed?.embedding)) return parsed.embedding;
      }
    } catch {}
  }
  return fallbackTextEmbeddingJs(text);
}

export async function embedBrollAsset(videoPath, metaText = '') {
  const { python } = resolveBinaries();
  if (python && videoPath && fs.existsSync(videoPath)) {
    try {
      const res = await runProcess(python, [path.join(PROJECT_ROOT, 'scripts', 'clip_embed.py'), 'video', path.resolve(videoPath), String(metaText || '')], { timeoutMs: 20_000 });
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout.trim());
        if (Array.isArray(parsed?.embedding)) return parsed.embedding;
      }
    } catch {}
  }
  return fallbackTextEmbeddingJs(metaText);
}

export function scoreAssetSemanticAndTags(asset, queryVec = null, queryText = '') {
  const vec = Array.isArray(asset?.embedding)
    ? asset.embedding
    : (() => { try { return asset?.embedding_json ? JSON.parse(asset.embedding_json) : null; } catch { return null; } })();
  const cos = queryVec && vec ? Math.max(0, cosineSimilarity(queryVec, vec)) : 0;
  const qTokens = String(queryText || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
  let tagBonus = 0;
  const tags = Array.isArray(asset?.tags) ? asset.tags : [];
  for (const t of tags) {
    if (qTokens.includes(String(t).toLowerCase())) tagBonus += 0.25;
  }
  const titleLow = String(asset?.title || '').toLowerCase();
  for (const qt of qTokens) {
    if (titleLow.includes(qt)) tagBonus += 0.12;
  }
  return { cosine: Number(cos.toFixed(4)), combinedScore: Number((cos + tagBonus).toFixed(4)) };
}

