import type { HermesReasoningLevel, HermesRun } from './hermes';

export type ReframeMode = 'dynamic_crop' | 'blur_fit' | 'center_crop' | 'split_screen' | 'speaker_aware' | 'passthrough';
export type DiscoveryMode = 'fixed' | 'all_best' | 'episodic';
export type RenderPolicy = 'top_n' | 'on_demand' | 'all';
export type RenderBatchScope = 'approved' | 'next_n' | 'all' | 'failed';
export type RenderFilter = 'all' | 'rendered' | 'not_rendered';
export type SourceQuality = '360' | '480' | '720' | '1080';
export type SubtitleStyle = 'karaoke' | 'bold' | 'clean' | 'pop' | 'glow' | 'box' | 'highlight' | 'animated';
type JobStatus = 'queued' | 'processing' | 'paused' | 'done' | 'failed' | 'cancelled';
type StageStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed';
type ClipStatus = 'pending' | 'approved' | 'rejected';
type ClipRenderStatus = 'not_rendered' | 'queued' | 'rendering' | 'rendered' | 'failed';

export type ManualClipInput = {
  start_sec?: number;
  end_sec?: number;
  peak_sec?: number;
};

export type Job = {
  id: string;
  source_type: 'url' | 'file';
  stream_url: string;
  source_path: string | null;
  source_key?: string | null;
  title: string;
  preset: string;
  reframe_mode: ReframeMode;
  discovery_mode?: DiscoveryMode;
  render_policy?: RenderPolicy;
  render_top_n?: number;
  min_score?: number;
  hermes_reasoning?: HermesReasoningLevel;
  hermes_model?: string | null;
  source_quality?: SourceQuality;
  subtitle_style?: SubtitleStyle;
  show_hook_banner?: boolean;
  auto_delete_source?: boolean;
  vocabulary_prompt?: string | null;
  source_language?: string | null;
  brand_kit_id?: string | null;
  status: JobStatus;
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
  status: StageStatus;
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
  speaker?: string | null;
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
  framing_x?: number | null;
  subtitle_style?: SubtitleStyle | null;
  episode_index?: number | null;
  start_label: string;
  end_label: string;
  thumbnail_concept: string;
  status: ClipStatus;
  rejection_reason: string | null;
  render_status: ClipRenderStatus;
  render_path: string | null;
  render_url: string | null;
  render_check?: {
    verifiedAt?: string;
    encoderUsed?: string | null;
    width?: number;
    height?: number;
    durationSec?: number;
    expectedDurationSec?: number | null;
    hasAudio?: boolean;
    syncChecked?: boolean;
    checksum?: string | null;
    bytes?: number;
    loudnessI?: number | null;
    loudnessTp?: number | null;
    loudnessLra?: number | null;
    silenceSec?: number | null;
    silenceRatio?: number | null;
    blackSec?: number | null;
    blackRatio?: number | null;
    qualityWarnings?: string[];
  } | null;
  render_checksum?: string | null;
  subtitle_path: string | null;
  error_message: string | null;
};

type SignalHotspot = {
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
