import path from 'node:path';
import { runProcess } from '../infra/process.js';
import { PROJECT_ROOT, resolveBinaries } from '../paths.js';

export async function detectSportsMoments({ videoPath, sport = 'soccer', durationSec = 0, onChild = null } = {}) {
  const { python } = resolveBinaries();
  if (!python || !videoPath) return [];
  const script = path.join(PROJECT_ROOT, 'scripts', 'sports-detect.py');
  try {
    const res = await runProcess(python, [script, path.resolve(videoPath), String(sport || 'soccer')], {
      onChild,
      timeoutMs: Math.max(45_000, Math.round(Number(durationSec || 60) * 150)),
    });
    if (res.code !== 0 || !res.stdout.trim()) return [];
    const parsed = JSON.parse(res.stdout.trim());
    return Array.isArray(parsed?.events) ? parsed.events : [];
  } catch {
    return [];
  }
}

export function sportsEventsToTimeline(events = [], durationSec = 0) {
  return (events || []).map(ev => ({
    t: Math.max(0, Math.min(Number(durationSec) || ev.peak_sec || 0, Number(ev.peak_sec) || 0)),
    mafd: Math.round((Number(ev.visual_burst) || 0.5) * 40),
    sceneScore: Number(((Number(ev.confidence) || 0.6) * 25).toFixed(2)),
    sportEvent: ev.type || 'big_chance',
  }));
}
