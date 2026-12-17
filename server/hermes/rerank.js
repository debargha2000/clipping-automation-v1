import { runProcess } from '../infra/process.js';
import { buildHermesCliArgs } from './prompt.js';

export function buildPairwisePrompt(clipA, clipB, platform = 'shorts') {
  const summarize = c => ({
    hook: String(c.hook || '').slice(0, 90),
    score: Number(c.score || c.base_score || 0),
    duration_sec: Number((Number(c.end_sec || 0) - Number(c.start_sec || 0)).toFixed(1)),
    tags: c.tags || [],
    excerpt: String(c.excerpt || '').slice(0, 220),
    rationale: String(c.rationale || '').slice(0, 140),
  });
  return [
    `Compare these two candidate clips for ${platform}. Return ONLY valid JSON: {"winner":"A"|"B","confidence":0.0..1.0}`,
    `Clip A: ${JSON.stringify(summarize(clipA))}`,
    `Clip B: ${JSON.stringify(summarize(clipB))}`,
  ].join('\n');
}

async function judgePair({ clipA, clipB, platform, hermes, model = null, reasoning = 'low', invokePair = null, onChild = null }) {
  if (invokePair) {
    return invokePair(clipA, clipB, buildPairwisePrompt(clipA, clipB, platform));
  }
  if (hermes) {
    try {
      const res = await runProcess(hermes, buildHermesCliArgs(reasoning, null, model), {
        stdinText: buildPairwisePrompt(clipA, clipB, platform),
        timeoutMs: 25_000,
        onChild,
      });
      const m = String(res.stdout || '').match(/\{[\s\S]*\}/);
      if (m) {
        const obj = JSON.parse(m[0]);
        if (obj.winner === 'A' || obj.winner === 'B') return { winner: obj.winner, confidence: Number(obj.confidence || 0.7) };
      }
    } catch {}
  }
  // Heuristic tiebreaker using composite score + hook punchiness
  const scoreA = Number(clipA.score ?? clipA.base_score ?? 0) + (String(clipA.hook || '').length >= 8 ? 1.5 : 0);
  const scoreB = Number(clipB.score ?? clipB.base_score ?? 0) + (String(clipB.hook || '').length >= 8 ? 1.5 : 0);
  return { winner: scoreA >= scoreB ? 'A' : 'B', confidence: Math.min(0.95, 0.5 + Math.abs(scoreA - scoreB) / 40) };
}

/**
 * Swiss-bracket pairwise tournament over the top 2N candidates so relative comparisons sharpen Top-N ranking.
 */
export async function rerankCandidates({
  candidates = [],
  targetCount = 6,
  platform = 'shorts',
  hermes = null,
  model = null,
  reasoning = 'low',
  invokePair = null,
  onChild = null,
} = {}) {
  if (!Array.isArray(candidates) || candidates.length <= 1) return candidates || [];
  const poolSize = Math.min(candidates.length, Math.max(4, targetCount * 2));
  const pool = candidates.slice(0, poolSize).map((c, idx) => ({ clip: c, idx, wins: 0, pts: 0 }));
  const remainder = candidates.slice(poolSize);

  const pairs = [];
  for (let i = 0; i < pool.length; i += 2) {
    if (i + 1 < pool.length) pairs.push([pool[i], pool[i + 1]]);
  }
  // Cross-bracket comparisons (top vs middle)
  for (let i = 0; i < Math.floor(pool.length / 2); i++) {
    const opp = pool[i + Math.floor(pool.length / 2)];
    if (opp && opp !== pool[i] && !pairs.some(([a, b]) => (a === pool[i] && b === opp))) {
      pairs.push([pool[i], opp]);
    }
  }

  for (const [entryA, entryB] of pairs.slice(0, 16)) {
    const verdict = await judgePair({
      clipA: entryA.clip,
      clipB: entryB.clip,
      platform,
      hermes,
      model,
      reasoning,
      invokePair,
      onChild,
    });
    const conf = Math.max(0.5, Math.min(1, Number(verdict?.confidence) || 0.7));
    if (verdict?.winner === 'B') {
      entryB.wins += 1;
      entryB.pts += conf;
    } else {
      entryA.wins += 1;
      entryA.pts += conf;
    }
  }

  pool.sort((a, b) => (b.wins - a.wins) || (b.pts - a.pts) || (Number(b.clip.score || 0) - Number(a.clip.score || 0)));
  return [
    ...pool.map((p, rank) => ({ ...p.clip, rerank_wins: p.wins, rerank_rank: rank + 1 })),
    ...remainder,
  ];
}
