export type HermesReasoningLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export type HermesCapabilitiesBase = {
  supportsReasoning: boolean;
  mandatory: boolean;
  supportedEfforts: HermesReasoningLevel[];
  supportsVision: boolean;
};

export type HermesModelCap = HermesCapabilitiesBase & {
  id: string;
  provider?: string;
  tier?: 'default' | 'free' | 'provider' | 'paid';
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
  reasoningCaps?: HermesCapabilitiesBase & {
    model: string | null;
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
  source_kind?: 'editorial' | 'platform_metrics';
  views: number | null;
  retention_pct: number | null;
  ctr_pct: number | null;
  viewer_rating: number | null;
  notes: string | null;
  tags_snapshot: string[];
  hook_words: number;
  created_at: string;
};

export type HermesWeightSnapshot = {
  id: string;
  label: string;
  trigger: string;
  feedback_count: number;
  created_at: string;
};

export type FeedbackSubmitInput = {
  clip_id: string;
  job_id?: string;
  decision: 'metrics';
  views?: number | null;
  retention_pct?: number | null;
  ctr_pct?: number | null;
  viewer_rating?: number | null;
  notes?: string | null;
};

export type HermesData = {
  memory: HermesRow[];
  cli: HermesCliInfo;
  runs: HermesRun[];
  snapshots?: HermesWeightSnapshot[];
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
