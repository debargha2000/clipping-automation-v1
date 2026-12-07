import type { Clip, Job } from '../types/domain';

const JOB_STATUS_STYLES: Record<string, string> = {
  queued: 'bg-[#141821] text-[var(--color-ink-dim)] border-[#232832]',
  processing: 'bg-[#1d1706] text-[var(--color-warn)] border-[#3a2d0b]',
  paused: 'bg-[#0f1b29] text-[#60a5fa] border-[#1e3a5f]',
  done: 'bg-[#111a0f] text-[var(--color-accent)] border-[#1e3515]',
  failed: 'bg-[#1b0f0f] text-[var(--color-danger)] border-[#3a1e1e]',
  cancelled: 'bg-[#141821] text-[var(--color-ink-dim)] border-[#232832]',
};

export function jobStatusChipClass(status: string): string {
  return `chip border ${JOB_STATUS_STYLES[status] || 'bg-[#141821] text-[var(--color-ink-dim)] border-[var(--color-line)]'}`;
}

export function clipStatusBadgeClass(status: Clip['status']): string {
  if (status === 'approved') return 'bg-[#111a0f] text-[var(--color-accent)] border-[#1e3515]';
  if (status === 'rejected') return 'bg-[#1b0f0f] text-[var(--color-danger)] border-[#3a1e1e]';
  return 'bg-[#141821] text-[var(--color-ink-dim)] border-[var(--color-line)]';
}

export function scoreColorVar(score: number): string {
  if (score >= 75) return 'var(--color-accent)';
  if (score >= 55) return 'var(--color-accent-2)';
  if (score >= 40) return 'var(--color-warn)';
  return 'var(--color-danger)';
}

export function formatWeightDeltaPct(weight: number): string {
  const prefix = weight >= 1 ? '+' : '';
  return `${prefix}${((weight - 1) * 100).toFixed(1)}%`;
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
