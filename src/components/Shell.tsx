import { Link, NavLink, useLocation } from 'react-router-dom';
import { Activity, AlertTriangle, ListChecks, Radio, Scissors, Share2, Sparkles, Settings2, Plus } from 'lucide-react';
import { ReactNode, useEffect, useState } from 'react';
import { fetchSocialHealth, seedHermesRequest } from '../lib/api';
import { StatusChip } from './ui/Primitives';

export default function Shell({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const [seeded, setSeeded] = useState<string | null>(null);
  const [publicUnlocked, setPublicUnlocked] = useState(false);

  useEffect(() => {
    fetchSocialHealth().then(h => setPublicUnlocked(Boolean(h && !h.privacyLock))).catch(() => {});
    if (sessionStorage.getItem('hermes_seeded') === '1') return;
    seedHermesRequest()
      .then(j => {
        sessionStorage.setItem('hermes_seeded', '1');
        if (j?.inserted) setSeeded(`+${j.inserted} baseline heuristics`);
      })
      .catch(() => {});
  }, []);

  const nav = [
    { to: '/', label: 'Jobs', icon: Scissors },
    { to: '/social', label: 'Social', icon: Share2 },
    { to: '/publish', label: 'Publish Queue', icon: ListChecks },
    { to: '/watched-channels', label: 'Watch Feeds', icon: Radio },
    { to: '/hermes', label: 'Hermes Agent', icon: Sparkles },
    { to: '/setup', label: 'System', icon: Settings2 },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-[var(--color-line)] bg-[rgba(10,11,13,0.88)] backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 flex items-center gap-3 sm:gap-6">
          <Link to="/" className="flex items-center gap-3 group shrink-0">
            <div className="relative w-8 h-8 rounded-lg bg-[var(--color-accent)] flex items-center justify-center overflow-hidden">
              <div className="absolute inset-0 grid-tex opacity-30"/>
              <Activity size={18} className="text-[#0b0d08] relative" strokeWidth={2.5} />
            </div>
            <div className="leading-tight">
              <div className="serif text-xl text-[var(--color-ink)]">clipsmith<span className="text-[var(--color-accent)]">.</span></div>
              <div className="hidden sm:block mono text-[10px] uppercase tracking-[0.2em] text-[var(--color-ink-mute)]">local pipeline • hermes cli</div>
            </div>
          </Link>

          <nav className="hidden lg:flex items-center gap-1 ml-4 xl:ml-6" aria-label="Primary">
            {nav.map(n => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.to === '/'}
                className={({ isActive }) =>
                  `px-3 py-1.5 rounded-md text-sm flex items-center gap-2 whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-[#141821] text-[var(--color-ink)] border border-[#232832]'
                      : 'text-[var(--color-ink-dim)] hover:text-[var(--color-ink)] border border-transparent'
                  }`
                }
              >
                <n.icon size={14} /> {n.label}
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 sm:gap-3 min-w-0">
            {seeded && <StatusChip tone="accent" className="hidden xl:inline-flex truncate">{seeded}</StatusChip>}
            {loc.pathname !== '/new' && (
              <Link to="/new" className="btn btn-primary py-2 px-3 sm:px-4 text-xs sm:text-[13px]">
                <Plus size={14}/> New job
              </Link>
            )}
          </div>
        </div>

        <nav className="lg:hidden border-t border-[var(--color-line)]/70 px-4 sm:px-6 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar" aria-label="Compact navigation">
          {nav.map(n => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/'}
              className={({ isActive }) =>
                `px-2.5 py-1 rounded-md text-xs flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-[#141821] text-[var(--color-ink)] border border-[#232832]'
                    : 'text-[var(--color-ink-dim)] hover:text-[var(--color-ink)] border border-transparent'
                }`
              }
            >
              <n.icon size={13} /> {n.label}
            </NavLink>
          ))}
        </nav>
      </header>

      {publicUnlocked && (
        <div className="bg-amber-950/50 border-b border-amber-700/60 px-4 sm:px-6 py-2 text-xs mono text-amber-200 flex items-center justify-center gap-2 text-center">
          <AlertTriangle size={13} className="shrink-0" />
          <span>Public social posting unlocked (CLIPSMITH_SOCIAL_PRIVACY_LOCK=0) — inspect targets before queuing.</span>
        </div>
      )}

      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {children}
      </main>

      <footer className="border-t border-[var(--color-line)] mt-10">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--color-ink-mute)] mono">
          <span>clipsmith · local full-stack pipeline</span>
          <span className="hidden sm:inline text-[var(--color-ink-mute)]">•</span>
          <span>yt-dlp + faster-whisper + ffmpeg + hermes cli</span>
          <span className="hidden sm:inline text-[var(--color-ink-mute)]">•</span>
          <Link to="/setup" className="text-[var(--color-accent)] hover:underline">system diagnostics →</Link>
        </div>
      </footer>
    </div>
  );
}
