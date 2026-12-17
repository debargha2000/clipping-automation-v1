export type SocialPlatform =
  | 'youtube'
  | 'instagram'
  | 'facebook'
  | 'tiktok'
  | 'linkedin'
  | 'threads'
  | 'bluesky'
  | 'x';

export type PublishTemplate = {
  id: string;
  account_id: string;
  caption_template: string;
  title_template: string;
  hashtag_set: string[];
  attribution_text: string;
  privacy: string;
  share_to_feed: boolean;
  min_spacing_sec: number;
  daily_cap_override: number | null;
  active: boolean;
  updated_at: string;
};

type AccountQuotaSnapshot = {
  accountId: string;
  platform: SocialPlatform;
  windowType: 'rolling_24h' | 'pt_midnight';
  used: number;
  accountUsed: number;
  dailyCap: number;
  remaining: number;
  queued: number;
  unitsUsed: number;
  unitCap: number | null;
  containersUsed: number | null;
  containerCap: number | null;
  minSpacingSec: number;
  lastActivityAt: string | null;
  quotaSource?: string;
  quotaSourceLabel?: string;
};

export type SocialAccount = {
  id: string;
  platform: SocialPlatform;
  external_id: string;
  parent_external_id: string | null;
  handle: string;
  display_name: string;
  scopes: string[];
  capabilities: { privacies?: string[]; maxDurationSec?: number };
  status: 'active' | 'paused' | 'reauth_required' | 'disconnected';
  last_error: string | null;
  last_used_at: string | null;
  template?: PublishTemplate | null;
  quota?: AccountQuotaSnapshot;
  created_at: string;
  updated_at: string;
};

export type PlannedPublishTarget = {
  job_id: string;
  clip_id: string;
  clip_hook: string;
  clip_score: number;
  account_id: string;
  account_handle: string;
  platform: SocialPlatform;
  priority_tier: 1 | 2 | 3;
  rendered_title: string;
  rendered_caption: string;
  caption_hash: string;
  scheduled_at: string;
  options: { privacy: string; tags?: string[]; share_to_feed?: boolean };
};

type PublishTargetStatus =
  | 'pending'
  | 'scheduled'
  | 'uploading'
  | 'processing_remote'
  | 'verifying'
  | 'published'
  | 'failed'
  | 'dead_letter'
  | 'paused'
  | 'cancelled';

export type PublishTarget = {
  id: string;
  job_id: string;
  clip_id: string;
  clip_hook?: string;
  account_id: string;
  account_handle?: string;
  account_name?: string;
  platform: SocialPlatform;
  idempotency_key: string;
  priority_tier: number;
  rendered_title: string;
  rendered_caption: string;
  caption_hash: string;
  options: Record<string, unknown>;
  status: PublishTargetStatus;
  scheduled_at: string | null;
  next_retry_at: string | null;
  published_at: string | null;
  remote_id: string | null;
  permalink: string | null;
  attempts: number;
  max_attempts: number;
  last_error_code: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type PublishAttempt = {
  id: string;
  target_id: string;
  attempt_num: number;
  phase: string;
  started_at: string;
  finished_at: string;
  http_status: number | null;
  quota_units: number;
  provider_code: string | null;
  provider_message: string | null;
  outcome: string;
  container_id: string | null;
};

export type SocialHealth = {
  ok: boolean;
  enabled: boolean;
  globalPaused: boolean;
  privacyLock: boolean;
  platforms: Record<SocialPlatform, boolean> & { s3Configured: boolean };
  quotas: AccountQuotaSnapshot[];
  expiringTokens: Array<{ accountId: string; platform: SocialPlatform; handle: string; expiresAt: string; daysLeft: number }>;
  yieldSummary: Array<{
    account_id: string;
    platform: SocialPlatform;
    handle: string;
    display_name: string;
    status: string;
    published_count: number;
    dead_letter_count: number;
    avg_views: number | null;
    avg_retention_pct: number | null;
    avg_ctr_pct: number | null;
  }>;
};
