export const ALL_REASONING_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const VALID_REASONINGS = new Set(ALL_REASONING_LEVELS);

export const COUNT_LIMITS = {
  TARGET_COUNT_DEFAULT: 6,
  TARGET_COUNT_MIN: 1,
  TARGET_COUNT_MAX: 200,
  RENDER_TOP_N_MIN: 0,
  RENDER_TOP_N_MAX: 200,
  MIN_SCORE_MIN: 0,
  MIN_SCORE_MAX: 95,
  MORE_CLIPS_DEFAULT: 8,
  MORE_CLIPS_MIN: 1,
  MORE_CLIPS_MAX: 200,
  MORE_CLIPS_RENDER_TOP_N_MAX: 50,
};

export const BASE_HERMES_MEMORY = [
  { tag: 'laughter_spike', heuristic: 'tag:laughter_spike', description: 'Laughter burst or comedic punchline in stream audio', weight: 1.12, confidence: 0.4, sample_size: 0, observed_lift: 12 },
  { tag: 'clutch_play', heuristic: 'tag:clutch_play', description: 'High-skill moment or decisive comeback', weight: 1.18, confidence: 0.5, sample_size: 0, observed_lift: 18 },
  { tag: 'rage_moment', heuristic: 'tag:rage_moment', description: 'Volume + emotional intensity spike', weight: 1.08, confidence: 0.35, sample_size: 0, observed_lift: 8 },
  { tag: 'surprise_reveal', heuristic: 'tag:surprise_reveal', description: 'Sudden visual/audio twist or reveal', weight: 1.10, confidence: 0.3, sample_size: 0, observed_lift: 10 },
  { tag: 'storytime', heuristic: 'tag:storytime', description: 'Self-contained narrative segment', weight: 1.03, confidence: 0.2, sample_size: 0, observed_lift: 3 },
  { tag: 'hot_take', heuristic: 'tag:hot_take', description: 'Opinionated declarative statement', weight: 1.07, confidence: 0.25, sample_size: 0, observed_lift: 7 },
  { tag: 'quotable_line', heuristic: 'tag:quotable_line', description: 'Short memorable one-liner', weight: 1.05, confidence: 0.25, sample_size: 0, observed_lift: 5 },
  { tag: 'chat_explosion', heuristic: 'tag:chat_explosion', description: 'High excitement or rapid reactions', weight: 1.15, confidence: 0.45, sample_size: 0, observed_lift: 15 },
  { tag: 'tutorial_tip', heuristic: 'tag:tutorial_tip', description: 'Actionable advice or numbered steps', weight: 0.98, confidence: 0.2, sample_size: 0, observed_lift: -2 },
  { tag: 'meme_reference', heuristic: 'tag:meme_reference', description: 'Reference to known meme or trend', weight: 1.06, confidence: 0.3, sample_size: 0, observed_lift: 6 },
  { tag: 'hook_short', heuristic: 'hook:short', description: 'Hook <= 6 words', weight: 1.12, confidence: 0.5, sample_size: 0, observed_lift: 12 },
  { tag: 'hook_long', heuristic: 'hook:long', description: 'Hook > 6 words', weight: 0.95, confidence: 0.35, sample_size: 0, observed_lift: -5 },
];

export const PIPELINE_STAGE_DEFS = [
  { key: 'ingest', label: 'Validate & acquire source (yt-dlp / local)', requires_worker: true, note: 'Validates permitted URL or local file and probes video metadata.' },
  { key: 'transcribe', label: 'Transcribe & profile signals (faster-whisper + scdet)', requires_worker: true, note: 'Extracts 16kHz audio, word timestamps, audio dynamics, and visual scene changes.' },
  { key: 'score', label: 'Score & select peak moments (Hermes Agent)', requires_worker: false, note: 'Ranks multimodal peaks using setup→climax→payoff framing & Hermes memory.' },
  { key: 'cut', label: 'Refine cut points', requires_worker: false, note: 'Snaps segment start/end to clean speech boundaries.' },
  { key: 'edit', label: 'Generate hooks & synchronized captions', requires_worker: false, note: 'Writes ASS/SRT captions aligned to exact clip timestamps.' },
  { key: 'render', label: 'Reframe 9:16 & render MP4s (FFmpeg)', requires_worker: true, note: 'Renders Top-N clips upfront and prepares remaining reels for on-demand render.' },
  { key: 'package', label: 'Package batch for review & ZIP export', requires_worker: false, note: 'Publishes playable previews, individual downloads, and batch ZIP.' },
];

export const STAGE_KEYS = PIPELINE_STAGE_DEFS.map(s => s.key);
