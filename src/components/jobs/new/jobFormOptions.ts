import type {
  DiscoveryMode,
  HealthInfo,
  HermesModelCap,
  HermesReasoningLevel,
  ReframeMode,
  RenderPolicy,
  SourceQuality,
  SubtitleStyle,
} from '../../../types/domain';

export interface OptionChoice<T extends string = string> {
  key: T;
  label: string;
  desc: string;
  badge?: string;
}

export type JobFormValues = {
  sourceQuality: SourceQuality;
  autoDeleteSource: boolean;
  preset: string;
  reframeMode: ReframeMode;
  subtitleStyle: SubtitleStyle;
  showHookBanner: boolean;
  vocabularyPrompt: string;
  sourceLanguage: string;
  hermesModel: string;
  hermesReasoning: HermesReasoningLevel;
  discoveryMode: DiscoveryMode;
  minScore: number;
  count: number;
  renderPolicy: RenderPolicy;
  renderTopN: number;
};

export const DEFAULT_JOB_FORM_VALUES: JobFormValues = {
  sourceQuality: '720',
  autoDeleteSource: false,
  preset: 'podcast',
  reframeMode: 'dynamic_crop',
  subtitleStyle: 'karaoke',
  showHookBanner: true,
  vocabularyPrompt: '',
  sourceLanguage: 'auto',
  hermesModel: '',
  hermesReasoning: 'medium',
  discoveryMode: 'all_best',
  minScore: 55,
  count: 6,
  renderPolicy: 'top_n',
  renderTopN: 6,
};

export const PRESET_OPTIONS: OptionChoice[] = [
  { key: 'gaming', label: 'Gaming stream', desc: 'Clutches, rage, chat spikes' },
  { key: 'irl', label: 'IRL / Just Chatting', desc: 'Storytime, reactions, quotable lines' },
  { key: 'podcast', label: 'Podcast / interview', desc: 'Hot takes, soundbites, tips' },
  { key: 'reaction', label: 'Reaction stream', desc: 'Watch-party, visible reactions' },
  { key: 'sports', label: 'Sports highlight', desc: 'Goals, saves, big plays, crowd roar' },
];

export const REFRAME_OPTIONS: OptionChoice<ReframeMode>[] = [
  { key: 'dynamic_crop', label: 'Dynamic speaker 9:16', desc: 'Tracks active speaker & shot cuts automatically', badge: 'recommended' },
  { key: 'speaker_aware', label: 'Face & speaker track 9:16', desc: 'Diarized face-tracked crop & dual speaker split' },
  { key: 'blur_fit', label: 'Blur-fit 9:16', desc: 'Keeps full horizontal scene over blurred backdrop' },
  { key: 'center_crop', label: 'Center crop 9:16', desc: 'Static centered 1080×1920 full-bleed crop' },
  { key: 'split_screen', label: 'Split cam 9:16', desc: 'Webcam+gameplay OR 2/3/4-speaker grid layout' },
  { key: 'passthrough', label: 'Vertical live passthrough', desc: 'Preserves native 9:16 frame without cropping' },
];

export const SOURCE_QUALITY_OPTIONS: OptionChoice<SourceQuality>[] = [
  { key: '1080', label: '1080p HD (crisp source)', desc: 'Best horizontal clarity for deep portrait crops' },
  { key: '720', label: '720p Fast (~3x smaller)', desc: 'Downloads & decodes faster on 1–4h streams', badge: 'recommended' },
  { key: '480', label: '480p Marathon (~6x smaller)', desc: 'Recommended for 8h+ streams (~3–4 GB vs 11+ GB)' },
  { key: '360', label: '360p Ultra-Fast (~10x smaller)', desc: 'Fastest ingest on 10h+ VODs & slow networks' },
];

export const SUBTITLE_OPTIONS: OptionChoice<SubtitleStyle>[] = [
  { key: 'karaoke', label: 'Karaoke highlight', desc: 'Word-by-word mint highlight synced to speech' },
  { key: 'pop', label: 'Pop bounce', desc: 'Energetic kinetic scale pop per caption phrase' },
  { key: 'glow', label: 'Neon glow', desc: 'Soft neon halo aura around bold captions' },
  { key: 'box', label: 'Pill box', desc: 'High-contrast rounded dark badge behind captions' },
  { key: 'highlight', label: 'Word snap highlight', desc: 'Instant per-word color transition on speech beat' },
  { key: 'bold', label: 'Bold static', desc: 'High-contrast white phrase captions' },
  { key: 'clean', label: 'Clean minimal', desc: 'Compact captions only, no burned top hook' },
  { key: 'animated', label: 'HyperFrames animated', desc: 'Alpha-composited lower-third & badge overlays' },
];

const REASONING_CATALOG: Record<HermesReasoningLevel, OptionChoice<HermesReasoningLevel>> = {
  none: { key: 'none', label: 'None', desc: 'Direct response without reasoning tokens' },
  minimal: { key: 'minimal', label: 'Minimal', desc: 'Ultra-light thinking pass' },
  low: { key: 'low', label: 'Low (fast)', desc: 'Quick single-pass selection' },
  medium: { key: 'medium', label: 'Medium (balanced)', desc: 'Calibrated multi-signal scoring (recommended)' },
  high: { key: 'high', label: 'High (deep critique)', desc: 'Adds 2nd-pass critique to prune weak cuts' },
  xhigh: { key: 'xhigh', label: 'Extra high', desc: 'Extended reasoning + deep 2nd-pass critique' },
  max: { key: 'max', label: 'Max effort', desc: 'Maximum model reasoning depth' },
  ultra: { key: 'ultra', label: 'Ultra reasoning', desc: 'Exhaustive highest-budget reasoning pass' },
};

const FALLBACK_EFFORTS: HermesReasoningLevel[] = ['low', 'medium', 'high'];

export function buildReasoningOptions(
  efforts: HermesReasoningLevel[] | undefined,
  mandatory = false
): OptionChoice<HermesReasoningLevel>[] {
  const list = efforts && efforts.length > 0 ? efforts : FALLBACK_EFFORTS;
  return list.map(key => {
    const base = REASONING_CATALOG[key] || { key, label: key, desc: 'Model reasoning level' };
    return list.length === 1 && mandatory ? { ...base, badge: 'model required' } : base;
  });
}

export function resolveModelEfforts(health: HealthInfo | null, modelId: string): {
  efforts: HermesReasoningLevel[];
  mandatory: boolean;
} {
  const models = health?.hermes?.models || [];
  const meta = modelId ? models.find(m => m.id === modelId) : null;
  const efforts = meta?.supportedEfforts || health?.hermes?.reasoningCaps?.supportedEfforts || FALLBACK_EFFORTS;
  const mandatory = meta?.mandatory ?? health?.hermes?.reasoningCaps?.mandatory ?? false;
  return { efforts, mandatory };
}

export function pickClosestReasoning(efforts: HermesReasoningLevel[], current: HermesReasoningLevel): HermesReasoningLevel {
  if (efforts.length === 0) return 'medium';
  if (efforts.includes(current)) return current;
  if (efforts.includes('medium')) return 'medium';
  return efforts[Math.floor(efforts.length / 2)];
}

export function formatModelOptionLabel(m: HermesModelCap): string {
  const badge = m.tier === 'default'
    ? 'active default'
    : m.tier === 'free'
      ? 'free'
      : m.tier === 'provider' && m.provider
        ? m.provider
        : m.tier === 'paid'
          ? 'paid · credits'
          : '';
  return `${m.id}${badge ? ` [${badge}]` : ''} (${m.supportedEfforts.join(' · ')})`;
}

export function estimateVodDiskText(quality: SourceQuality): string {
  const perHour: Record<SourceQuality, string> = { '1080': '1.8–2.5', '720': '0.8–1.2', '480': '0.4–0.6', '360': '0.2–0.3' };
  const tenHour = quality === '1080' ? '18–25 GB' : quality === '480' ? '4–6 GB' : 'varies';
  return `${quality}p VOD averages ~${perHour[quality]} GB/hr source (${tenHour} on 10h streams) + rendered clips.`;
}

export const DISCOVERY_OPTIONS: OptionChoice<DiscoveryMode>[] = [
  {
    key: 'all_best',
    label: 'All probable best reels',
    desc: 'Scans the entire stream in chapters & keeps every strong moment (no batch cap)',
    badge: 'recommended',
  },
  {
    key: 'fixed',
    label: 'Fixed batch count',
    desc: 'Picks a specific number per batch; generate more batches anytime later',
  },
  {
    key: 'episodic',
    label: 'Episodic chapters (1–10 min)',
    desc: 'Slices podcasts & streams chronologically by chapters into coherent longer episodes',
  },
];

export const RENDER_POLICY_OPTIONS: OptionChoice<RenderPolicy>[] = [
  {
    key: 'top_n',
    label: 'Top N + on-demand',
    desc: 'Renders Top N immediately; preview & render any other reel in 1 click',
  },
  {
    key: 'on_demand',
    label: 'On-demand only',
    desc: 'Fastest discovery — inspect transcripts & preview first, render what you pick',
  },
  {
    key: 'all',
    label: 'Render all upfront',
    desc: 'Renders every discovered reel to 9:16 MP4 right away',
  },
];
