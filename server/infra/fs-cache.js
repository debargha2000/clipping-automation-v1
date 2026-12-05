import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TRACKING_QUERY_PARAMS = new Set(['si', 'feature', 'pp', 'fbclid', 'gclid', 'list', 'index']);

/** Stream-hash a local media file into a prefixed SHA-256 cache key. */
export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(`sha256:${hash.digest('hex')}`));
  });
}

/** Normalize equivalent video URLs (e.g. youtu.be and watch?v=) into a stable source key. */
export function canonicalizeStreamUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');

    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      if (id) return `yt:${id}`;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = u.searchParams.get('v');
      if (v) return `yt:${v}`;
      const parts = u.pathname.split('/').filter(Boolean);
      if (['shorts', 'live', 'embed'].includes(parts[0]) && parts[1]) {
        return `yt:${parts[1]}`;
      }
    }

    for (const k of [...u.searchParams.keys()]) {
      if (k.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(k)) {
        u.searchParams.delete(k);
      }
    }
    u.hash = '';
    const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    const qs = u.searchParams.toString();
    return `url:${u.protocol}//${host}${u.port ? `:${u.port}` : ''}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return null;
  }
}

/** Hardlink cached media into a new job workspace, falling back to file copy across volumes. */
export function linkOrCopyFile(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
  } catch {}
  try {
    fs.linkSync(srcPath, destPath);
  } catch {
    fs.copyFileSync(srcPath, destPath);
  }
}
