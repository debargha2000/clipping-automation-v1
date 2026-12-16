import { getConfig } from '../../config.js';
import { getHealthCounts, listPublishAttempts, listPublishTargets, listSocialAccounts } from '../../db/repositories.js';
import { probeHermesCli } from '../../hermes/cli.js';
import { resolveBinaries } from '../../paths.js';
import { probeWhisperRuntime } from '../../pipeline/media.js';
import { getSystemResourcesOverview } from '../../pipeline/resources.js';
import { redactSecretText } from '../../social/vault.js';
import { requireJobBundle, requireUuid } from '../validators.js';

function sanitizeDiagnosticUrl(raw) {
  if (!raw) return raw;
  return redactSecretText(String(raw)).replace(/([?&](?:token|sig|signature|key|expires|auth|X-Amz-[^=]+)=)[^&\s]+/gi, '$1[REDACTED]');
}

function sendRedactedJsonDownload(res, filename, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export async function handleDiagnosticRoutes({ req, res, pathname, db }) {
  if (pathname === '/api/diagnostics' && req.method === 'GET') {
    const bins = resolveBinaries();
    const cfg = getConfig();
    const [hermes, whisper] = await Promise.all([probeHermesCli(), probeWhisperRuntime()]);
    const resources = await getSystemResourcesOverview({ whisperCuda: Boolean(whisper?.cuda) });
    const accounts = listSocialAccounts(db).map(a => ({
      id: a.id, platform: a.platform, handle: a.handle, status: a.status,
      last_error: a.last_error ? redactSecretText(a.last_error) : null, last_used_at: a.last_used_at,
    }));
    sendRedactedJsonDownload(res, 'clipsmith-system-diagnostics.json', {
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      nodeVersion: process.version,
      binaries: { ffmpeg: Boolean(bins.ffmpeg), ffprobe: Boolean(bins.ffprobe), ytdlp: Boolean(bins.ytdlp), python: Boolean(bins.python), hermes: Boolean(bins.hermes) },
      whisper,
      hermes: { healthy: hermes?.healthy, version: hermes?.version, model: hermes?.model, provider: hermes?.provider, statusText: hermes?.statusText },
      resources,
      counts: getHealthCounts(db),
      social: { enabled: cfg.social.enabled, privacyLock: cfg.social.privacyLock, accountCount: accounts.length, accounts },
    });
    return true;
  }

  const jobDiagMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/diagnostics$/);
  if (jobDiagMatch && req.method === 'GET') {
    const jobId = requireUuid(jobDiagMatch[1]);
    const bundle = requireJobBundle(db, jobId, { includeTranscript: false });
    const targets = listPublishTargets(db, { jobId, limit: 200 }).map(t => ({
      id: t.id, clip_id: t.clip_id, account_id: t.account_id, platform: t.platform, status: t.status,
      attempts: t.attempts, last_error_code: t.last_error_code,
      last_error: t.last_error ? redactSecretText(t.last_error) : null,
      public_media_url: sanitizeDiagnosticUrl(t.public_media_url),
      scheduled_at: t.scheduled_at, published_at: t.published_at,
      attemptLog: listPublishAttempts(db, t.id).map(a => ({
        attempt_num: a.attempt_num, phase: a.phase, http_status: a.http_status, outcome: a.outcome,
        provider_code: a.provider_code, provider_message: a.provider_message ? redactSecretText(a.provider_message) : null,
      })),
    }));
    sendRedactedJsonDownload(res, `clipsmith-job-${jobId.slice(0, 8)}-diagnostics.json`, {
      generatedAt: new Date().toISOString(),
      job: {
        ...bundle.job,
        stream_url: sanitizeDiagnosticUrl(bundle.job.stream_url),
        error_message: bundle.job.error_message ? redactSecretText(bundle.job.error_message) : null,
      },
      stages: bundle.stages,
      hermesRuns: bundle.hermesRuns.map(r => ({
        ...r,
        error: r.error ? redactSecretText(r.error) : null,
        raw_response: undefined,
      })),
      clips: bundle.clips.map(c => ({
        id: c.id, hook: c.hook, score: c.score, status: c.status, render_status: c.render_status,
        render_checksum: c.render_checksum, error_message: c.error_message ? redactSecretText(c.error_message) : null,
        render_check: c.render_check,
      })),
      publishTargets: targets,
    });
    return true;
  }

  return false;
}
