import type { Clip, Job, TranscriptSegment } from '../types/domain';

export type ToneKind = 'accent' | 'warn' | 'info' | 'cyan' | 'danger' | 'neutral';

export const TONE_STYLES: Record<ToneKind, { surface: string; border: string; text: string }> = {
  accent: { surface: 'bg-[#111a0f]', border: 'border-[#1e3515]', text: 'text-[var(--color-accent)]' },
  warn: { surface: 'bg-[#1d1706]', border: 'border-[#3a2d0b]', text: 'text-[var(--color-warn)]' },
  info: { surface: 'bg-[#0f1b29]', border: 'border-[#1e3a5f]', text: 'text-[#60a5fa]' },
  cyan: { surface: 'bg-[#0f1a1c]', border: 'border-[#153036]', text: 'text-[var(--color-accent-2)]' },
  danger: { surface: 'bg-[#1b0f0f]', border: 'border-[#3a1e1e]', text: 'text-[var(--color-danger)]' },
  neutral: { surface: 'bg-[#141821]', border: 'border-[#232832]', text: 'text-[var(--color-ink-dim)]' },
};

export function toneChipClass(tone: ToneKind): string {
  const s = TONE_STYLES[tone];
  return `${s.surface} ${s.border} ${s.text}`;
}

const JOB_STATUS_TONES: Record<string, ToneKind> = {
  queued: 'neutral',
  processing: 'warn',
  paused: 'info',
  done: 'accent',
  failed: 'danger',
  cancelled: 'neutral',
};

export function jobStatusChipClass(status: string): string {
  const tone = JOB_STATUS_TONES[status] ?? 'neutral';
  return `chip border ${toneChipClass(tone)}`;
}

export function clipStatusBadgeClass(status: Clip['status']): string {
  if (status === 'approved') return toneChipClass('accent');
  if (status === 'rejected') return toneChipClass('danger');
  return 'bg-[#141821] text-[var(--color-ink-dim)] border-[var(--color-line)]';
}

export function scoreColorVar(score: number): string {
  if (score >= 75) return 'var(--color-accent)';
  if (score >= 55) return 'var(--color-accent-2)';
  if (score >= 40) return 'var(--color-warn)';
  return 'var(--color-danger)';
}

export function isJobActive(status: string | undefined): boolean {
  return status === 'queued' || status === 'processing';
}

export function isJobLocked(status: string | undefined): boolean {
  return isJobActive(status) || status === 'paused';
}

export function formatWeightDeltaPct(weight: number): string {
  const prefix = weight >= 1 ? '+' : '';
  return `${prefix}${((weight - 1) * 100).toFixed(1)}%`;
}

export function formatBytes(bytes: number | null | undefined): string {
  const b = Number(bytes || 0);
  if (b <= 0) return '0 B';
  if (b >= 1024 ** 3) return `${(b / (1024 ** 3)).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / (1024 ** 2)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function formatElapsedMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

export const LOW_CONFIDENCE_THRESHOLD = 0.6;

export function isLowConfidenceWord(word: TranscriptSegment['words'][number] | undefined): boolean {
  const probability = Number(word?.probability);
  return Number.isFinite(probability) && probability < LOW_CONFIDENCE_THRESHOLD;
}

export function summarizeWordConfidence(
  segments: TranscriptSegment[] | undefined,
): { mean: number; counted: number; lowCount: number } | null {
  const words = (segments || []).flatMap(seg => seg.words || []);
  const scored = words.filter(w => Number.isFinite(Number(w.probability)));
  if (scored.length === 0) return null;
  const total = scored.reduce((sum, w) => sum + Number(w.probability), 0);
  return {
    mean: total / scored.length,
    counted: scored.length,
    lowCount: scored.filter(isLowConfidenceWord).length,
  };
}

export function jobDiscoverySummary(job: Job): string {
  return job.discovery_mode === 'all_best'
    ? `all best · score ≥${job.min_score ?? 55}`
    : `batch · ${job.target_count} clips`;
}

export function jobRenderPolicySummary(job: Job): string {
  if (job.render_policy === 'on_demand') return 'render · on-demand';
  if (job.render_policy === 'all') return 'render · all';
  return `render · Top ${job.render_top_n ?? 6} + on-demand`;
}
