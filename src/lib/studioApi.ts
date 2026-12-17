import { api, jsonRequest, postJson } from './http';

export type BrandKit = {
  id: string;
  name: string;
  font_name: string;
  primary_color: string;
  secondary_color: string;
  watermark_position: string;
  watermark_opacity: number;
};

export type BrollAsset = {
  id: string;
  title: string;
  tags: string[];
  local_path: string;
  duration_sec: number;
  semantic?: { combinedScore: number };
};

export type ClipOverlay = {
  id: string;
  clip_id: string;
  asset_id: string;
  start_sec: number;
  end_sec: number;
  mode: string;
  opacity: number;
};

export type ClipVoiceover = {
  id: string;
  clip_id: string;
  language: string;
  voice: string;
  audio_path: string;
  script_text?: string;
  duck_db?: number;
};

export type ClipComment = {
  id: string;
  clip_id: string;
  author_name: string;
  timestamp_sec: number;
  body: string;
  created_at: string;
};

export type WebhookRow = {
  id: string;
  name: string;
  url: string;
  events_json?: string;
  events?: string[];
  active: number;
  created_at: string;
};

export type PluginInfo = {
  name: string;
  version?: string;
  capabilities?: string[];
  runtime?: string;
  error?: string | null;
};

export const fetchBrandKits = () => api<{ brand_kits: BrandKit[] }>('/api/brand-kits');
export const createBrandKitRequest = (body: Partial<BrandKit> & { name: string }) =>
  postJson<BrandKit>('/api/brand-kits', body);
export const deleteBrandKitRequest = (id: string) =>
  jsonRequest<{ deleted: boolean }>(`/api/brand-kits/${id}`, 'DELETE');
export const assignJobBrandKitRequest = (jobId: string, brandKitId: string | null) =>
  jsonRequest<{ ok: boolean; brand_kit_id: string | null }>(`/api/jobs/${jobId}/brand-kit`, 'PATCH', { brand_kit_id: brandKitId });

export const searchBrollRequest = (q = '', semantic = true) =>
  api<{ assets: BrollAsset[] }>(`/api/broll?q=${encodeURIComponent(q)}&semantic=${semantic ? '1' : '0'}`);
export const fetchClipOverlays = (clipId: string) =>
  api<{ overlays: ClipOverlay[] }>(`/api/clips/${clipId}/overlays`);
export const addClipOverlayRequest = (clipId: string, body: { asset_id: string; start_sec?: number; end_sec?: number; mode?: string }) =>
  postJson<ClipOverlay>(`/api/clips/${clipId}/overlays`, body);
export const autoSuggestOverlaysRequest = (clipId: string, mode = 'cutaway') =>
  postJson<{ overlays: ClipOverlay[] }>(`/api/clips/${clipId}/overlays/auto`, { mode, max_overlays: 3 });
export const deleteClipOverlayRequest = (clipId: string, overlayId: string) =>
  jsonRequest<{ deleted: boolean }>(`/api/clips/${clipId}/overlays/${overlayId}`, 'DELETE');

export const fetchClipVoiceover = (clipId: string) =>
  api<{ voiceover: ClipVoiceover | null }>(`/api/clips/${clipId}/voiceover`);
export const generateClipVoiceoverRequest = (clipId: string, body: { script_text?: string; language?: string; voice?: string; duck_db?: number; lipsync?: boolean }) =>
  postJson<{ voiceover: ClipVoiceover; lipsync: { outputPath?: string } | null }>(`/api/clips/${clipId}/voiceover`, body);
export const deleteClipVoiceoverRequest = (clipId: string) =>
  jsonRequest<{ deleted: boolean }>(`/api/clips/${clipId}/voiceover`, 'DELETE');

export const fetchClipComments = (clipId: string) =>
  api<{ comments: ClipComment[] }>(`/api/clips/${clipId}/comments`);
export const addClipCommentRequest = (clipId: string, body: { body: string; author_name?: string; timestamp_sec?: number }) =>
  postJson<ClipComment>(`/api/clips/${clipId}/comments`, body);

export type DeadLetterDelivery = {
  id: string;
  webhook_id: string;
  webhook_name: string;
  event_type: string;
  attempt_num: number;
  error: string | null;
  created_at: string;
};

export const fetchWebhooks = () => api<WebhookRow[]>('/api/webhooks');
export const fetchDeadLetterDeliveries = () => api<{ deliveries: DeadLetterDelivery[] }>('/api/webhooks/dead-letter');
export const retryWebhookDeliveryRequest = (id: string) => postJson<{ id: string; status: string }>(`/api/webhooks/deliveries/${id}/retry`);
export const createWebhookRequest = (body: { name: string; url: string; secret?: string; events?: string[] }) =>
  postJson<WebhookRow>('/api/webhooks', body);
export const testWebhookRequest = (id: string) =>
  postJson<{ status: string; id: string }>(`/api/webhooks/${id}/test`);
export const deleteWebhookRequest = (id: string) =>
  jsonRequest<{ deleted: boolean }>(`/api/webhooks/${id}`, 'DELETE');

export const fetchPlugins = () => api<{ plugins: PluginInfo[]; loaded: number }>('/api/plugins');
export const reloadPluginsRequest = () => postJson<{ plugins: PluginInfo[]; loaded: number }>('/api/plugins/reload');

export const fetchPushVapid = () => api<{ publicKey: string }>('/api/push/vapid');
export const subscribePushRequest = (sub: { endpoint: string; keys: Record<string, string> }) =>
  postJson<{ subscription: { endpoint: string } }>('/api/push/subscribe', sub);
export const testPushRequest = () => postJson<{ sent?: number; failed?: number }>('/api/push/test');
