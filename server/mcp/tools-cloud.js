import { getConfig } from '../config.js';
import { assertPublicSourceUrl } from '../infra/url-guard.js';

export const CLOUD_TOOL_DEFS = [
  {
    name: 'burst_render',
    description: 'Dispatch render workload to external GPU worker (RunPod / Vast.ai) when CLIPSMITH_CLOUD_BURST_ENABLED=1.',
    inputSchema: {
      type: 'object',
      properties: {
        clips: { type: 'array', items: { type: 'string' } },
        gpuType: { type: 'string' },
        maxPricePerHour: { type: 'number' },
      },
      required: ['clips'],
    },
  },
];

export async function dispatchCloudBurstRender({ clips = [], gpuType = 'RTX3090', maxPricePerHour = 0.5, fetchFn = fetch } = {}) {
  const cfg = getConfig().cloud;
  if (!cfg.burstEnabled) {
    throw new Error('Cloud GPU burst is disabled (set CLIPSMITH_CLOUD_BURST_ENABLED=1 to enable).');
  }
  if (!cfg.apiKey) {
    throw new Error('CLIPSMITH_CLOUD_API_KEY is required for cloud GPU burst workers.');
  }
  const provider = cfg.provider === 'vast' ? 'vast' : 'runpod';
  const endpoint = provider === 'vast'
    ? 'https://console.vast.ai/api/v0/asks/'
    : 'https://api.runpod.io/graphql';
  await assertPublicSourceUrl(endpoint, { allowPrivate: false });

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      provider,
      gpuType,
      maxPricePerHour: Number(maxPricePerHour) || 0.5,
      clipIds: clips,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Cloud GPU provider HTTP ${res.status}`);
  const payload = await res.json().catch(() => ({}));
  return {
    ok: true,
    provider,
    gpuType,
    dispatchedClips: clips.length,
    remoteJobId: payload.id || payload.jobId || `burst_${Date.now()}`,
  };
}

export async function executeCloudTool(name, args = {}) {
  if (name === 'burst_render') return dispatchCloudBurstRender(args);
  return null;
}
