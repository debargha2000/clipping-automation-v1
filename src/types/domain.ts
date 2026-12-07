export type HermesReasoningLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export type HermesModelCap = {
  id: string;
  supportsReasoning: boolean;
  mandatory: boolean;
  supportedEfforts: HermesReasoningLevel[];
  supportsVision: boolean;
  provider?: string;
  tier?: 'default' | 'free' | 'provider' | 'paid';
};

export type Job = {
  id: string;
  source_type: 'url' | 'file';
  stream_url: string;
  source_path: string | null;
  source_key?: string | null;
  title: string;
  preset: string;
  reframe_mode: 'dynamic_crop' | 'blur_fit' | 'center_crop' | 'split_screen';
  discovery_mode?: 'fixed' | 'all_best';
  render_policy?: 'top_n' | 'on_demand' | 'all';
  render_top_n?: number;
  min_score?: number;
  hermes_reasoning?: HermesReasoningLevel;
  hermes_model?: string | null;
  source_quality?: '360' | '480' | '720' | '1080';
  subtitle_style?: 'karaoke' | 'bold' | 'clean';
  show_hook_banner?: boolean;
  status: 'queued' | 'processing' | 'paused' | 'done' | 'failed' | 'cancelled';
  current_stage: string;
  error_message: string | null;
  duration_sec: number | null;
  video_width: number | null;
  video_height: number | null;
  target_count: number;
  clips_generated: number;
  progress_pct?: number;
  created_at: string;
  updated_at: string;
};

export type Stage = {
  id: string;
  job_id: string;
  position: number;
  key: string;
  label: string;
  requires_worker: boolean;
  progress: number;
  note: string;
  error: string | null;
  status: 'queued' | 'running' | 'paused' | 'done' | 'failed';
  started_at: string | null;
  finished_at: string | null;
};

export type TranscriptSegment = {
  id: string;
  job_id: string;
  idx: number;
  start_sec: number;
  end_sec: number;
  text: string;
  words: Array<{ start: number; end: number; word: string; probability?: number }>;
};

export type Clip = {
  id: string;
  job_id: string;
  batch_index?: number;
  hook: string;
  caption: string;
  excerpt?: string | null;
  rationale: string;
  tags: string[];
  score: number;
  base_score: number;
  feedback_boost: number;
  duration_sec: number;
  start_sec: number;
  end_sec: number;
  start_label: string;
  end_label: string;
  thumbnail_concept: string;
  status: 'pending' | 'approved' | 'rejected';
  rejection_reason: string | null;
  render_status: 'not_rendered' | 'queued' | 'rendering' | 'rendered' | 'failed';
  render_path: string | null;
  render_url: string | null;
  subtitle_path: string | null;
  error_message: string | null;
};

export type HermesRow = {
  id: string;
  heuristic: string;
  tag: string;
  description: string;
  weight: number;
  confidence: number;
  sample_size: number;
  observed_lift: number;
  last_updated: string;
};

export type HermesRun = {
  id: string;
  job_id: string | null;
  mode: 'hermes_cli' | 'heuristic_fallback';
  model: string | null;
  prompt_summary: string | null;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
};

export type HermesCliInfo = {
  installed: boolean;
  healthy?: boolean;
  probing?: boolean;
  binary: string | null;
  version: string | null;
  model: string | null;
  provider: string | null;
  reasoningCaps?: {
    model: string | null;
    supportsReasoning: boolean;
    mandatory: boolean;
    supportedEfforts: HermesReasoningLevel[];
    supportsVision: boolean;
    source: 'cache' | 'default';
  };
  models?: HermesModelCap[];
  statusText: string;
};

export type Feedback = {
  id: string;
  clip_id: string;
  job_id: string;
  decision: 'approved' | 'rejected' | 'metrics';
  views: number | null;
  retention_pct: number | null;
  ctr_pct: number | null;
  viewer_rating: number | null;
  notes: string | null;
  tags_snapshot: string[];
  hook_words: number;
  created_at: string;
};

export type HealthInfo = {
  ok: boolean;
  storage: string;
  binaries: {
    ffmpeg: boolean;
    ffprobe: boolean;
    ytdlp: boolean;
    python: boolean;
    hermes: boolean;
  };
  hermes: HermesCliInfo;
  whisper?: {
    available: boolean;
    device: string;
    cuda: boolean;
    model: string;
  };
  resources?: {
    mode: string;
    cpuCount: number;
    cpuModel: string;
    totalRamMb: number;
    freeRamMb: number;
    gpuName: string | null;
    vramTotalMb: number;
    vramFreeMb: number;
    hasNvenc: boolean;
    hasAmf: boolean;
    hasCudaDecode: boolean;
    renderWorkers: number;
    framingWorkers: number;
    whisperWorkers: number;
    jobConcurrency: number;
  };
  counts: {
    jobs: number;
    clips: number;
    feedback: number;
  };
};

export type HermesData = {
  memory: HermesRow[];
  cli: HermesCliInfo;
  runs: HermesRun[];
  metrics: {
    totalJobs: number;
    totalClips: number;
    renderedClips: number;
    totalFeedback: number;
    avgRetention: string | null;
    avgViews: number | null;
    approvedClips: number;
    rejectedClips: number;
  };
};

export type SignalHotspot = {
  peak_sec: number;
  start_sec: number;
  end_sec: number;
  peak_score: number;
  signal_count: number;
  reasons: string[];
};

export type SignalOverview = {
  hasAudio: boolean;
  hasVisual: boolean;
  hasHeatmap: boolean;
  chapters: Array<{ start_sec: number; end_sec: number; title: string }>;
  hotspots: SignalHotspot[];
  curve: number[];
};

export type JobBundle = {
  job: Job;
  stages: Stage[];
  clips: Clip[];
  transcript: TranscriptSegment[];
  hermesRuns: HermesRun[];
  signals?: SignalOverview | null;
};
