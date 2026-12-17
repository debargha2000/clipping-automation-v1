import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig } from '../config.js';
import { removeFileSafeSync } from '../infra/process.js';
import { ALLOWED_UPLOAD_EXTS } from './constants.js';
import { BadRequestError, PayloadTooLargeError } from './errors.js';
import { safeSlug } from './io.js';

const DANGEROUS_EXT_RE = /\.(?:exe|dll|bat|cmd|ps1|sh|js|mjs|cjs|vbs|msi|com|scr|hta|html|htm|svg)$/i;

function isDangerousUploadHeader(head) {
  if (!head || head.length < 2) return false;
  if (head[0] === 0x4d && head[1] === 0x5a) return true; // PE/MZ executable
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return true; // ELF
  if (head.length >= 4 && head[0] === 0xca && head[1] === 0xfe && head[2] === 0xba && head[3] === 0xbe) return true; // Mach-O
  const textHead = head.slice(0, 64).toString('utf8').trimStart().toLowerCase();
  return textHead.startsWith('<!doctype') || textHead.startsWith('<html') || textHead.startsWith('<script') || textHead.startsWith('#!/');
}

function validateUploadFilename(rawHeader) {
  let rawName = String(rawHeader || 'video.mp4');
  try { rawName = decodeURIComponent(rawName); } catch {}
  const base = path.basename(rawName).trim();
  const ext = path.extname(base).toLowerCase();
  if (!ext || !ALLOWED_UPLOAD_EXTS.has(ext)) {
    throw new BadRequestError(`Unsupported video file type "${ext || '(none)'}". Allowed: ${[...ALLOWED_UPLOAD_EXTS].join(', ')}`);
  }
  const stem = base.slice(0, -ext.length);
  if (DANGEROUS_EXT_RE.test(stem)) {
    throw new BadRequestError('Disallowed double file extension in upload filename.');
  }
  const safeBase = safeSlug(stem, 'upload');
  return { rawBase: base, safeBase, ext };
}

/** Streams a raw upload request to uploadsDir with size limits, backpressure, and header checks. */
export async function streamVerifiedUpload(req, uploadsDir) {
  const maxBytes = getConfig().server.maxUploadBytes;
  const { rawBase, safeBase, ext } = validateUploadFilename(req.headers['x-filename']);
  const destPath = path.join(uploadsDir, `${crypto.randomUUID().slice(0, 8)}_${safeBase}${ext}`);

  let bytes = 0;
  let tooLarge = false;
  let headChecked = false;
  const headChunks = [];
  const rejectTooLarge = () => {
    removeFileSafeSync(destPath);
    throw new PayloadTooLargeError(`Upload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit. Raise CLIPSMITH_MAX_UPLOAD_BYTES to upload larger files.`);
  };

  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(destPath);
      let settled = false;
      const fail = err => {
        if (!settled) { settled = true; try { out.destroy(); } catch {} reject(err); }
      };
      out.on('drain', () => { if (!settled) req.resume(); });
      req.on('data', chunk => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > maxBytes) { tooLarge = true; req.resume(); return; }
        if (!headChecked) {
          headChunks.push(chunk);
          const joined = Buffer.concat(headChunks);
          if (isDangerousUploadHeader(joined)) {
            req.pause();
            fail(new BadRequestError('Uploaded payload matches an executable or script signature rather than media.'));
            return;
          }
          if (joined.length >= 64) headChecked = true;
        }
        if (!out.write(chunk)) req.pause();
      });
      req.on('end', () => out.end());
      out.on('finish', () => { if (!settled) { settled = true; resolve(bytes); } });
      out.on('error', fail);
      req.on('error', fail);
      req.on('aborted', () => fail(new Error('Upload aborted by client')));
    });
  } catch (err) {
    if (tooLarge) rejectTooLarge();
    removeFileSafeSync(destPath);
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError(err?.message || 'Upload failed');
  }
  if (tooLarge) rejectTooLarge();

  const stat = fs.statSync(destPath);
  if (stat.size === 0) {
    removeFileSafeSync(destPath);
    throw new BadRequestError('Uploaded file was empty');
  }
  return { filePath: destPath, filename: safeSlug(path.basename(rawBase, ext), 'upload') + ext, size: stat.size };
}
