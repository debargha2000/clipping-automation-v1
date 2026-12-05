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

export const REFRAME_OPTIONS: OptionChoice<'blur_fit' | 'center_crop' | 'split_screen'>[] = [
  { key: 'blur_fit', label: 'Blur-fit 9:16', desc: 'Keeps full horizontal scene over blurred backdrop' },
  { key: 'center_crop', label: 'Center crop 9:16', desc: 'Full-bleed 1080×1920 center crop' },
  { key: 'split_screen', label: 'Split cam 9:16', desc: 'Top webcam corner + bottom main gameplay stacked' },
];

export const SUBTITLE_OPTIONS: OptionChoice<'karaoke' | 'bold' | 'clean'>[] = [
  { key: 'karaoke', label: 'Karaoke highlight', desc: 'Word-by-word mint highlight synced to speech' },
  { key: 'bold', label: 'Bold static', desc: 'High-contrast white phrase captions' },
  { key: 'clean', label: 'Clean minimal', desc: 'Compact captions only, no burned top hook' },
];

export const REASONING_OPTIONS: OptionChoice<'low' | 'medium' | 'high'>[] = [
  { key: 'low', label: 'Low (fast)', desc: 'Quick single-pass selection' },
  { key: 'medium', label: 'Medium (balanced)', desc: 'Calibrated multi-signal scoring (recommended)' },
  { key: 'high', label: 'High (deep critique)', desc: 'Adds 2nd-pass critique to prune weak cuts' },
];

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
