import type { HermesReasoningLevel } from '../../../types/domain';

export interface OptionChoice<T extends string = string> {
  key: T;
  label: string;
  desc: string;
  badge?: string;
}

export const PRESET_OPTIONS: OptionChoice[] = [
  { key: 'gaming', label: 'Gaming stream', desc: 'Clutches, rage, chat spikes' },
  { key: 'irl', label: 'IRL / Just Chatting', desc: 'Storytime, reactions, quotable lines' },
  { key: 'podcast', label: 'Podcast / interview', desc: 'Hot takes, soundbites, tips' },
  { key: 'reaction', label: 'Reaction stream', desc: 'Watch-party, visible reactions' },
];

export const REFRAME_OPTIONS: OptionChoice<'dynamic_crop' | 'blur_fit' | 'center_crop' | 'split_screen'>[] = [
  { key: 'dynamic_crop', label: 'Dynamic speaker 9:16', desc: 'Tracks active speaker & shot cuts automatically', badge: 'recommended' },
  { key: 'blur_fit', label: 'Blur-fit 9:16', desc: 'Keeps full horizontal scene over blurred backdrop' },
  { key: 'center_crop', label: 'Center crop 9:16', desc: 'Static centered 1080×1920 full-bleed crop' },
  { key: 'split_screen', label: 'Split cam 9:16', desc: 'Top webcam corner + bottom main gameplay stacked' },
];

export const SOURCE_QUALITY_OPTIONS: OptionChoice<'1080' | '720' | '480' | '360'>[] = [
  { key: '1080', label: '1080p HD (crisp source)', desc: 'Best horizontal clarity for deep portrait crops' },
  { key: '720', label: '720p Fast (~3x smaller)', desc: 'Downloads & decodes faster on 1–4h streams' },
  { key: '480', label: '480p Marathon (~6x smaller)', desc: 'Recommended for 8h+ streams (~3–4 GB vs 11+ GB)' },
  { key: '360', label: '360p Ultra-Fast (~10x smaller)', desc: 'Fastest ingest on 10h+ VODs & slow networks' },
];

export const SUBTITLE_OPTIONS: OptionChoice<'karaoke' | 'bold' | 'clean'>[] = [
  { key: 'karaoke', label: 'Karaoke highlight', desc: 'Word-by-word mint highlight synced to speech' },
  { key: 'bold', label: 'Bold static', desc: 'High-contrast white phrase captions' },
  { key: 'clean', label: 'Clean minimal', desc: 'Compact captions only, no burned top hook' },
];

export const REASONING_CATALOG: Record<HermesReasoningLevel, OptionChoice<HermesReasoningLevel>> = {
  none: { key: 'none', label: 'None', desc: 'Direct response without reasoning tokens' },
  minimal: { key: 'minimal', label: 'Minimal', desc: 'Ultra-light thinking pass' },
  low: { key: 'low', label: 'Low (fast)', desc: 'Quick single-pass selection' },
  medium: { key: 'medium', label: 'Medium (balanced)', desc: 'Calibrated multi-signal scoring (recommended)' },
  high: { key: 'high', label: 'High (deep critique)', desc: 'Adds 2nd-pass critique to prune weak cuts' },
  xhigh: { key: 'xhigh', label: 'Extra high', desc: 'Extended reasoning + deep 2nd-pass critique' },
  max: { key: 'max', label: 'Max effort', desc: 'Maximum model reasoning depth' },
  ultra: { key: 'ultra', label: 'Ultra reasoning', desc: 'Exhaustive highest-budget reasoning pass' },
};

export const REASONING_OPTIONS: OptionChoice<HermesReasoningLevel>[] = [
  REASONING_CATALOG.low,
  REASONING_CATALOG.medium,
  REASONING_CATALOG.high,
];

export function buildReasoningOptions(
  efforts: HermesReasoningLevel[] | undefined,
  mandatory = false
): OptionChoice<HermesReasoningLevel>[] {
  const list = efforts && efforts.length > 0 ? efforts : (['low', 'medium', 'high'] as HermesReasoningLevel[]);
  return list.map(key => {
    const base = REASONING_CATALOG[key] || { key, label: key, desc: 'Model reasoning level' };
    if (list.length === 1 && mandatory) {
      return { ...base, badge: 'model required' };
    }
    return base;
  });
}

export const DISCOVERY_OPTIONS: OptionChoice<'all_best' | 'fixed'>[] = [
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
];

export const RENDER_POLICY_OPTIONS: OptionChoice<'top_n' | 'on_demand' | 'all'>[] = [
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
