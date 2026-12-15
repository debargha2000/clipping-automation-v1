import crypto from 'node:crypto';
import fs from 'node:fs';
import { getConfig } from '../config.js';
import { updatePublishTarget } from '../db/repositories.js';

function hmac(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeS3Path(key) {
  return key.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

function assertS3Config(s3) {
  if (!s3.endpoint || !s3.bucket || !s3.accessKeyId || !s3.secretAccessKey || !s3.publicBaseUrl) {
    throw new Error('Public object storage (CLIPSMITH_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY/PUBLIC_BASE_URL) is required for Meta media pulls.');
  }
}

export function buildSignedS3Headers({ method, endpoint, bucket, region, objectKey, accessKeyId, secretAccessKey, contentType = null, contentLength = null, query = '', now = new Date() }) {
  const ep = new URL(endpoint);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = 'UNSIGNED-PAYLOAD';
  const basePath = ep.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${encodeURIComponent(bucket)}${objectKey ? `/${encodeS3Path(objectKey)}` : ''}`;

  const hdrs = {
    host: ep.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) hdrs['content-type'] = contentType;
  if (contentLength != null) hdrs['content-length'] = String(contentLength);

  const sortedKeys = Object.keys(hdrs).sort();
  const canonicalHeaders = sortedKeys.map(k => `${k}:${hdrs[k]}\n`).join('');
  const signedHeaders = sortedKeys.join(';');
  const canonicalRequest = [method.toUpperCase(), canonicalUri, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    url: `${ep.origin}${canonicalUri}${query ? `?${query}` : ''}`,
    headers: {
      ...hdrs,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export function publicUrlForObject(s3, objectKey) {
  return `${s3.publicBaseUrl.replace(/\/+$/, '')}/${encodeS3Path(objectKey)}`;
}

export async function ensureClipStagedInObjectStore(db, target, clipPath) {
  const s3 = getConfig().social.s3;
  assertS3Config(s3);
  const objectKey = target.public_object_key || `clips/${target.job_id}/${target.clip_id}.mp4`;
  const stat = fs.statSync(clipPath);
  const publicUrl = publicUrlForObject(s3, objectKey);

  const headReq = buildSignedS3Headers({ method: 'HEAD', ...s3, objectKey });
  const headRes = await fetch(headReq.url, { method: 'HEAD', headers: headReq.headers, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (headRes?.ok && Number(headRes.headers.get('content-length')) === stat.size) {
    updatePublishTarget(db, target.id, { public_object_key: objectKey, public_media_url: publicUrl });
    return { objectKey, publicUrl, reused: true };
  }

  const putReq = buildSignedS3Headers({
    method: 'PUT',
    ...s3,
    objectKey,
    contentType: 'video/mp4',
    contentLength: stat.size,
  });
  const stream = fs.createReadStream(clipPath);
  const putRes = await fetch(putReq.url, {
    method: 'PUT',
    headers: putReq.headers,
    body: stream,
    duplex: 'half',
    signal: AbortSignal.timeout(300_000),
  });
  if (!putRes.ok) {
    const body = await putRes.text().catch(() => '');
    throw new Error(`Object storage upload failed (${putRes.status}): ${body.slice(0, 200)}`);
  }
  updatePublishTarget(db, target.id, { public_object_key: objectKey, public_media_url: publicUrl });
  return { objectKey, publicUrl, reused: false };
}

function hasS3Credentials(s3) {
  return Boolean(s3?.endpoint && s3?.bucket && s3?.accessKeyId && s3?.secretAccessKey);
}

async function deleteObjectFromStore(s3, objectKey) {
  const delReq = buildSignedS3Headers({ method: 'DELETE', ...s3, objectKey });
  try {
    const res = await fetch(delReq.url, { method: 'DELETE', headers: delReq.headers, signal: AbortSignal.timeout(15_000) });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

function decodeXmlText(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseS3ListXml(xml) {
  const items = [];
  const blockRe = /<Contents>([\s\S]*?)<\/Contents>/gi;
  let m;
  while ((m = blockRe.exec(xml)) !== null) {
    const block = m[1];
    const keyM = /<Key>([^<]+)<\/Key>/i.exec(block);
    const modM = /<LastModified>([^<]+)<\/LastModified>/i.exec(block);
    if (keyM && modM) {
      items.push({ key: decodeXmlText(keyM[1]), lastModifiedMs: Date.parse(decodeXmlText(modM[1])) });
    }
  }
  const trunc = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
  const nextM = trunc ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/i.exec(xml) : null;
  return { items, nextToken: nextM ? decodeXmlText(nextM[1]) : null };
}

export async function cleanupStagedObjectIfUnused(db, target) {
  const key = target?.public_object_key;
  if (!key) return false;
  const s3 = getConfig().social.s3;
  if (!hasS3Credentials(s3)) return false;

  const activeUsers = db.prepare(`
    SELECT COUNT(*) AS c FROM publish_targets
    WHERE public_object_key = ?
      AND id != ?
      AND status IN ('pending', 'scheduled', 'uploading', 'processing_remote', 'verifying', 'failed')
  `).get(key, target.id).c;
  if (activeUsers > 0) return false;

  return deleteObjectFromStore(s3, key);
}

/**
 * Sweeps S3/R2 objects under `clips/` older than CLIPSMITH_SOCIAL_S3_TTL_HOURS
 * that are no longer referenced by any active or failed publish target.
 */
export async function pruneExpiredStagedObjects(db, { now = new Date() } = {}) {
  const cfg = getConfig().social;
  const s3 = cfg.s3;
  if (!hasS3Credentials(s3) || cfg.s3TtlHours <= 0) return { scanned: 0, deleted: 0 };

  const cutoffMs = now.getTime() - cfg.s3TtlHours * 3_600_000;
  const checkActive = db.prepare(`
    SELECT COUNT(*) AS c FROM publish_targets
    WHERE status IN ('pending', 'scheduled', 'uploading', 'processing_remote', 'verifying', 'failed')
      AND (public_object_key = ? OR ('clips/' || job_id || '/' || clip_id || '.mp4') = ?)
  `);

  let token = null;
  let scanned = 0;
  let deleted = 0;
  for (let page = 0; page < 20; page++) {
    const pairs = [['list-type', '2'], ['prefix', 'clips/']];
    if (token) pairs.push(['continuation-token', token]);
    pairs.sort((a, b) => a[0].localeCompare(b[0]));
    const query = pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

    const req = buildSignedS3Headers({ method: 'GET', ...s3, objectKey: '', query, now });
    const res = await fetch(req.url, { method: 'GET', headers: req.headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) break;
    const xml = await res.text();
    const { items, nextToken } = parseS3ListXml(xml);
    for (const item of items) {
      scanned++;
      if (!Number.isFinite(item.lastModifiedMs) || item.lastModifiedMs >= cutoffMs) continue;
      if (checkActive.get(item.key, item.key).c > 0) continue;
      if (await deleteObjectFromStore(s3, item.key)) deleted++;
    }
    if (!nextToken) break;
    token = nextToken;
  }
  return { scanned, deleted };
}
