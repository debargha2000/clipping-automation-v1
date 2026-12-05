import { scoreColorVar } from '../../lib/format';

export function ScoreRing({ score }: { score: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, score / 100));
  const dash = c * pct;
  const color = scoreColorVar(score);

  return (
    <div className="relative w-[48px] h-[48px]">
      <svg width="48" height="48" viewBox="0 0 48 48">
        <circle cx="24" cy="24" r={r} stroke="rgba(255,255,255,0.12)" strokeWidth="4" fill="black" fillOpacity="0.65" />
        <circle
          cx="24"
          cy="24"
          r={r}
          stroke={color}
          strokeWidth="4"
          fill="transparent"
          strokeDasharray={`${dash} ${c - dash}`}
          strokeDashoffset={c / 4}
          strokeLinecap="round"
          transform="rotate(-90 24 24)"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center mono text-xs text-white">{score}</div>
    </div>
  );
}
