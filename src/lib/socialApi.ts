import { api, jsonRequest, postJson } from './http';
import type {
  PlannedPublishTarget,
  PublishAttempt,
  PublishTarget,
  PublishTemplate,
  SocialAccount,
  SocialHealth,
  SocialPlatform,
} from '../types/social';

export function fetchSocialAccounts() {
  return api<{
    accounts: SocialAccount[];
    platforms: Record<SocialPlatform, boolean> & { s3Configured: boolean };
    privacyLock: boolean;
    socialEnabled?: boolean;
    globalPaused: boolean;
    callbackUrls?: Record<SocialPlatform, string>;
  }>('/api/social/accounts');
}

export function fetchSocialHealth() {
  return api<SocialHealth>('/api/social/health');
}

export function connectSocialPlatformRequest(platform: SocialPlatform) {
  return postJson<{ ok: boolean; authUrl: string; state: string }>(`/api/social/accounts/${platform}/connect`, {
    frontend_origin: window.location.origin,
  });
}

export function connectBlueskyRequest(identifier: string, app_password: string) {
  return postJson<{ account: SocialAccount }>('/api/social/accounts/bluesky/connect', { identifier, app_password });
}

export function updateAccountTemplateRequest(accountId: string, patch: Partial<PublishTemplate> & { allow_public?: boolean }) {
  return jsonRequest<{ ok: boolean; template: PublishTemplate }>(`/api/social/accounts/${accountId}/template`, 'PUT', patch);
}

export function toggleAccountPauseRequest(accountId: string, paused: boolean) {
  return postJson<{ ok: boolean; account: SocialAccount }>(`/api/social/accounts/${accountId}/pause`, { paused });
}

export function disconnectAccountRequest(accountId: string) {
  return jsonRequest<{ ok: boolean }>(`/api/social/accounts/${accountId}`, 'DELETE');
}

export function toggleGlobalSocialPauseRequest(paused: boolean) {
  return postJson<{ ok: boolean; globalPaused: boolean }>('/api/social/pause', { paused });
}

export function planJobPublishRequest(
  jobId: string,
  payload: { clip_ids?: string[]; account_ids?: string[]; matrix?: Record<string, Record<string, boolean>>; start_at?: string; allow_public?: boolean },
) {
  return postJson<{
    ok: boolean;
    planned: PlannedPublishTarget[];
    skipped: Array<{ clip_id: string; account_id: string; reason: string }>;
    unrenderedClipIds: string[];
  }>(`/api/jobs/${jobId}/publish-plan`, payload);
}

export function queueJobPublishRequest(
  jobId: string,
  payload: { targets?: PlannedPublishTarget[]; clip_ids?: string[]; account_ids?: string[]; matrix?: Record<string, Record<string, boolean>>; allow_public?: boolean },
) {
  return postJson<{ ok: boolean; count: number; targets: PublishTarget[] }>(`/api/jobs/${jobId}/publish`, payload);
}

export function fetchPublishTargets(params: { jobId?: string; accountId?: string; status?: string } = {}) {
  const qs = new URLSearchParams();
  if (params.jobId) qs.set('job_id', params.jobId);
  if (params.accountId) qs.set('account_id', params.accountId);
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  const q = qs.toString();
  return api<{ targets: PublishTarget[] }>(`/api/publish/targets${q ? `?${q}` : ''}`);
}

export function fetchPublishTargetDetail(targetId: string) {
  return api<{ target: PublishTarget; attempts: PublishAttempt[]; metrics: Array<Record<string, unknown>> }>(`/api/publish/targets/${targetId}`);
}

export function retryPublishTargetRequest(targetId: string) {
  return postJson<{ ok: boolean; target: PublishTarget }>(`/api/publish/targets/${targetId}/retry`);
}

export function cancelPublishTargetRequest(targetId: string) {
  return postJson<{ ok: boolean; target: PublishTarget }>(`/api/publish/targets/${targetId}/cancel`);
}

export function submitPublishMetricsRequest(payload: {
  target_id: string;
  views?: number | null;
  retention_pct?: number | null;
  ctr_pct?: number | null;
  likes?: number | null;
  shares?: number | null;
  viewer_rating?: number | null;
}) {
  return postJson<{ ok: boolean; metricId: string; memoryUpdates: number }>('/api/publish/metrics', payload);
}

export function syncPublishMetricsRequest(targetId?: string) {
  return postJson<{ ok: boolean; checked: number; updated: number; skipped: number; errors: Array<{ targetId: string; platform: string; error: string }> }>(
    '/api/publish/sync-metrics',
    targetId ? { target_id: targetId } : {}
  );
}
