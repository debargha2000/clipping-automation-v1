import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { MIME_TYPES } from './constants.js';
import { BadRequestError, PayloadTooLargeError } from './errors.js';

export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) {
        reject(new PayloadTooLargeError('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new BadRequestError('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function safeSlug(text, fallback = 'clip') {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

export function pipeFileWithErrors(res, filePath, opts = {}) {
  const stream = fs.createReadStream(filePath, opts);
  const cleanup = () => {
    if (!stream.destroyed) stream.destroy();
  };
  res.once('close', cleanup);
  stream.on('error', err => {
    console.error('stream error', err);
    if (!res.headersSent) sendJson(res, 404, { error: 'Media file not found' });
    else res.destroy();
  });
  stream.pipe(res);
}

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Filename, X-ClipSmith-Token',
  });
  res.end(body);
}

export function serveVideoFile(req, res, filePath, { downloadName = null } = {}) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'Media file not found' });
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const extMime = MIME_TYPES[path.extname(filePath).toLowerCase()];
  const headers = {
    'Content-Type': extMime || 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  if (downloadName) {
    headers['Content-Disposition'] = `attachment; filename="${downloadName}"`;
  }

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    let start;
    let end;
    if (match[1] === '') {
      const suffix = parseInt(match[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;
    }
    if (total === 0 || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    pipeFileWithErrors(res, filePath, { start, end });
    return;
  }

  res.writeHead(200, { ...headers, 'Content-Length': total });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeFileWithErrors(res, filePath);
}

export function serveStaticDist(req, res, pathname, staticDist) {
  if (!((req.method === 'GET' || req.method === 'HEAD') && fs.existsSync(staticDist))) {
    return false;
  }
  const staticRoot = path.resolve(staticDist);
  const candidate = path.resolve(staticRoot, pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
  const insideStatic = candidate === staticRoot || candidate.startsWith(staticRoot + path.sep);
  const fileToServe = insideStatic && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    ? candidate
    : path.join(staticRoot, 'index.html');
  if (!fs.existsSync(fileToServe)) return false;

  const ext = path.extname(fileToServe).toLowerCase();
  const runtimeToken = getConfig().server.token;
  if (ext === '.html' && runtimeToken) {
    const html = fs.readFileSync(fileToServe, 'utf8');
    const injected = html.includes('</head>')
      ? html.replace('</head>', `<script>window.__CLIPSMITH_TOKEN__=${JSON.stringify(runtimeToken)};</script></head>`)
      : html;
    const buf = Buffer.from(injected, 'utf8');
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext], 'Content-Length': buf.length });
    res.end(req.method === 'HEAD' ? undefined : buf);
    return true;
  }

  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  if (req.method === 'HEAD') res.end();
  else pipeFileWithErrors(res, fileToServe);
  return true;
}
