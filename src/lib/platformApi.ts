import { api, jsonRequest, postJson } from './http';

export type WatchedChannel = {
  id: string;
  platform: string;
  channel_id: string;
  channel_name: string | null;
  channel_url: string | null;
  feed_url: string | null;
  backlog_mode: 'all' | 'latest' | 'none';
  active: boolean;
  last_polled_at: string | null;
  last_video_id: string | null;
};

export type CreatorProfile = {
  id: string;
  creator_key: string;
  display_name: string;
  topics: Array<{ keyword: string; count: number; weight?: number }>;
  catchphrases: Array<{ phrase: string; count: number }>;
  collaborators: Array<{ name: string; count: number; role?: string }>;
  series: Array<{ title: string; episode?: number; count: number }>;
  updated_at: string;
};

export type WorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  role: string;
  created_at: string;
};

export type ApiKeyRow = {
  id: string;
  name: string;
  key_prefix: string;
  role: string;
  created_at: string;
};

type RegistryPluginItem = {
  name: string;
  version: string;
  description?: string;
  url?: string;
  runtime?: string;
};

export const fetchWatchedChannels = () => api<{ channels: WatchedChannel[] }>('/api/watched-channels');
export const addWatchedChannelRequest = (body: { platform: string; channel_url: string; channel_name?: string; backlog_mode?: string }) =>
  postJson<{ channel: WatchedChannel }>('/api/watched-channels', body);
export const pollWatchedChannelRequest = (id: string) =>
  postJson<{ createdJobs: string[]; seen: number }>(`/api/watched-channels/${id}/poll`);
export const toggleWatchedChannelRequest = (id: string, active: boolean) =>
  jsonRequest<{ channel: WatchedChannel }>(`/api/watched-channels/${id}`, 'PATCH', { active });
export const deleteWatchedChannelRequest = (id: string) =>
  jsonRequest<{ deleted: boolean }>(`/api/watched-channels/${id}`, 'DELETE');

export const fetchCreatorProfiles = () => api<{ profiles: CreatorProfile[] }>('/api/hermes/creator-profiles');

export const dubClipRequest = (clipId: string, body: { target_language: string; dual_audio?: boolean }) =>
  postJson<{ ok: boolean; language: string; translatedSegments: number }>(`/api/clips/${clipId}/dub`, body);

export const fetchWorkspacesList = () => api<{ workspaces: WorkspaceRow[] }>('/api/workspaces');
export const createWorkspaceRequest = (name: string) => postJson<WorkspaceRow>('/api/workspaces', { name });
export const fetchApiKeys = (workspaceId?: string) => api<{ keys: ApiKeyRow[] }>(`/api/api-keys${workspaceId ? `?workspace_id=${workspaceId}` : ''}`);
export const createApiKeyRequest = (body: { name: string; role?: string; workspace_id?: string }) =>
  postJson<{ key: ApiKeyRow; token: string }>('/api/api-keys', body);
export const deleteApiKeyRequest = (id: string) => jsonRequest<{ deleted: boolean }>(`/api/api-keys/${id}`, 'DELETE');

export const fetchPluginRegistry = () => api<{ plugins: RegistryPluginItem[]; source?: string }>('/api/plugins/registry');
