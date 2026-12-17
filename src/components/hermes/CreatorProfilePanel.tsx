import { UserCheck } from 'lucide-react';
import type { CreatorProfile } from '../../lib/api';

export function CreatorProfilePanel({ profiles }: { profiles: CreatorProfile[] }) {
  return (
    <section className="card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UserCheck size={16} className="text-[var(--color-accent)]" />
          <h2 className="serif text-2xl text-[var(--color-ink)]">Creator Profile Learning</h2>
        </div>
        <span className="mono text-[11px] text-[var(--color-ink-mute)]">{profiles.length} creator(s) learned</span>
      </div>
      {profiles.length === 0 ? (
        <p className="text-xs text-[var(--color-ink-dim)]">Run jobs or watch channels to automatically extract recurring topics, catchphrases, series titles, and collaborators.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {profiles.map(p => (
            <div key={p.id} className="p-3.5 rounded bg-black/25 border border-[var(--color-line)] space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-white truncate">{p.display_name || p.creator_key}</span>
                <span className="mono text-[10px] text-zinc-500 truncate">{p.creator_key}</span>
              </div>
              {p.topics.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {p.topics.slice(0, 6).map(t => (
                    <span key={t.keyword} className="chip border border-[var(--color-line)] text-zinc-300 text-[10px]">{t.keyword} ({t.count})</span>
                  ))}
                </div>
              )}
              {p.catchphrases.length > 0 && (
                <div className="text-zinc-400 text-[11px]">Phrases: {p.catchphrases.slice(0, 4).map(c => c.phrase).join(' · ')}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
