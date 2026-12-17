import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, removeFileSafeSync, runProcess } from '../../infra/process.js';
import { formatEta } from '../progress.js';

/**
 * Runs faster-whisper across multiple CPU shard workers for long audios when CUDA is unavailable,
 * or executes a single fast GPU/short-audio pass cleanly.
 */
export async function runParallelWhisper({
  python,
  scriptPath,
  wavPath,
  transcriptJsonPath,
  modelName,
  durationSec,
  plan,
  whisperCfg,
  vocabularyPrompt = null,
  sourceLanguage = null,
  resume = false,
  act = null,
  registerChild,
  onProgress,
}) {
  const dur = Math.max(1, Number(durationSec) || 1);
  const startedAt = Date.now();
  const workerCount = dur >= 240 ? Math.max(1, Number(plan?.whisperWorkers || 1)) : 1;
  const checkAbort = () => {
    if (act?.cancelled) throw new Error('Cancelled by user');
    if (act?.pauseRequested) throw new Error('Paused by user');
  };

  if (!resume) {
    try {
      for (const f of fs.readdirSync(path.dirname(transcriptJsonPath))) {
        if (f.startsWith('transcript') && (f.endsWith('.partial.json') || f.includes('_shard_'))) {
          removeFileSafeSync(path.join(path.dirname(transcriptJsonPath), f));
        }
      }
    } catch {}
  }

  const formatRateAndEta = pct => {
    const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
    const doneAudioSec = (pct / 100) * dur;
    const rate = doneAudioSec / elapsedSec;
    if (pct <= 1 || rate <= 0.05) return '';
    const remSec = Math.max(0, (dur - doneAudioSec) / rate);
    return ` · ${rate.toFixed(1)}x realtime · ETA ${formatEta(remSec)}`;
  };

  if (workerCount <= 1) {
    const threads = Math.max(2, Number(plan?.cpuBudget || 6));
    checkAbort();
    const trRes = await runProcess(python, [scriptPath, wavPath, transcriptJsonPath, modelName], {
      timeoutMs: whisperCfg.timeoutMs,
      idleTimeoutMs: whisperCfg.idleTimeoutMs,
      env: {
        WHISPER_THREADS: String(threads),
        CLIPSMITH_WHISPER_RESUME: resume ? '1' : '0',
        ...(plan?.whisperForceCpu ? { WHISPER_DEVICE: 'cpu' } : {}),
        ...(whisperCfg.maxVramMb > 0 ? { WHISPER_MAX_VRAM_MB: String(whisperCfg.maxVramMb) } : {}),
        ...(vocabularyPrompt ? { CLIPSMITH_WHISPER_PROMPT: String(vocabularyPrompt) } : {}),
        ...(sourceLanguage ? { CLIPSMITH_WHISPER_LANG: String(sourceLanguage) } : {}),
      },
      onChild: registerChild,
      onStderr: chunk => {
        const hit = [...chunk.matchAll(/\[progress\]\s+(\d+)%\s*([^\r\n]*)/g)].at(-1);
        if (hit) {
          const pct = Math.max(0, Math.min(99, Number(hit[1])));
          onProgress?.(pct, `${pct}% ${hit[2]}${formatRateAndEta(pct)}`.trim());
        }
      },
    });
    checkAbort();
    if (trRes.code !== 0 || !fs.existsSync(transcriptJsonPath)) {
      const partialPath = transcriptJsonPath + '.partial.json';
      const partialHint = fs.existsSync(partialPath)
        ? ` Partial progress preserved at ${partialPath} — inspectable there.`
        : '';
      throw new Error(`Whisper transcription failed: ${(trRes.stderr || trRes.stdout).trim().slice(-500)}${partialHint}`);
    }
    return JSON.parse(fs.readFileSync(transcriptJsonPath, 'utf8'));
  }

  const overlapSec = 8;
  const span = dur / workerCount;
  const threadsPerWorker = Math.max(2, Math.floor((plan?.cpuBudget || 8) / workerCount));
  const shardDir = path.dirname(transcriptJsonPath);
  const shardPaths = [];
  let doneShards = 0;

  const shards = Array.from({ length: workerCount }, (_, idx) => {
    const coreStart = idx * span;
    const coreEnd = idx === workerCount - 1 ? dur : (idx + 1) * span;
    const sliceStart = Math.max(0, coreStart - (idx > 0 ? overlapSec : 0));
    const sliceEnd = Math.min(dur, coreEnd + (idx < workerCount - 1 ? overlapSec : 0));
    const outPath = path.join(shardDir, `transcript_shard_${idx}.json`);
    shardPaths.push(outPath);
    return { idx, coreStart, coreEnd, sliceStart, sliceDur: sliceEnd - sliceStart, outPath };
  });

  const shardPct = new Array(workerCount).fill(0);
  await Promise.all(
    shards.map(async sh => {
      checkAbort();
      if (resume) {
        const existing = readJsonSafe(sh.outPath, null);
        if (Array.isArray(existing?.segments)) {
          shardPct[sh.idx] = 100;
          doneShards++;
          const avg = Math.round(shardPct.reduce((a, b) => a + b, 0) / workerCount);
          onProgress?.(avg, `Reused shard ${sh.idx + 1}/${workerCount} (${avg}%)`);
          return;
        }
      }
      const res = await runProcess(
        python,
        [scriptPath, wavPath, sh.outPath, modelName, sh.sliceStart.toFixed(2), sh.sliceDur.toFixed(2)],
        {
          timeoutMs: whisperCfg.timeoutMs,
          idleTimeoutMs: whisperCfg.idleTimeoutMs,
          env: {
            WHISPER_THREADS: String(threadsPerWorker),
            CLIPSMITH_WHISPER_RESUME: resume ? '1' : '0',
            ...(plan?.whisperForceCpu ? { WHISPER_DEVICE: 'cpu' } : {}),
            ...(whisperCfg.maxVramMb > 0 ? { WHISPER_MAX_VRAM_MB: String(whisperCfg.maxVramMb) } : {}),
            ...(vocabularyPrompt ? { CLIPSMITH_WHISPER_PROMPT: String(vocabularyPrompt) } : {}),
            ...(sourceLanguage ? { CLIPSMITH_WHISPER_LANG: String(sourceLanguage) } : {}),
          },
          onChild: registerChild,
          onStderr: chunk => {
            const hit = [...chunk.matchAll(/\[progress\]\s+(\d+)%/g)].at(-1);
            if (hit) {
              shardPct[sh.idx] = Math.min(99, Number(hit[1]));
              const avg = Math.round(shardPct.reduce((a, b) => a + b, 0) / workerCount);
              onProgress?.(avg, `${avg}% across ${workerCount} shards${formatRateAndEta(avg)}`);
            }
          },
        }
      );
      checkAbort();
      if (res.code !== 0 || !fs.existsSync(sh.outPath)) {
        throw new Error(`Whisper shard ${sh.idx + 1}/${workerCount} failed: ${(res.stderr || res.stdout).trim().slice(-300)}`);
      }
      shardPct[sh.idx] = 100;
      doneShards++;
      const avg = Math.round(shardPct.reduce((a, b) => a + b, 0) / workerCount);
      onProgress?.(avg, `${doneShards}/${workerCount} parallel shards finished (${avg}%)${formatRateAndEta(avg)}`);
    })
  );
  checkAbort();

  const payloads = shards.map(sh => ({ sh, data: JSON.parse(fs.readFileSync(sh.outPath, 'utf8')) }));
  const mergedSegments = [];
  const seenTimeline = new Map();

  for (const { sh, data } of payloads) {
    for (const seg of data.segments || []) {
      const mid = (Number(seg.start) + Number(seg.end)) * 0.5;
      if ((sh.idx > 0 && mid < sh.coreStart) || (sh.idx < workerCount - 1 && mid >= sh.coreEnd)) continue;
      mergedSegments.push(seg);
    }
    for (const pt of data.audio_timeline || []) {
      const key = Math.round(Number(pt.t) * 10);
      if (!seenTimeline.has(key)) seenTimeline.set(key, pt);
    }
  }
  mergedSegments.sort((a, b) => Number(a.start) - Number(b.start));
  const mergedTimeline = [...seenTimeline.values()].sort((a, b) => Number(a.t) - Number(b.t));

  const first = payloads[0]?.data || {};
  const combined = {
    model: modelName,
    language: first.language || 'en',
    language_probability: first.language_probability ?? 1.0,
    duration: Number(dur.toFixed(3)),
    segments: mergedSegments,
    audio_timeline: mergedTimeline,
  };
  fs.writeFileSync(transcriptJsonPath, JSON.stringify(combined, null, 2), 'utf8');
  for (const p of shardPaths) {
    removeFileSafeSync(p);
    removeFileSafeSync(p + '.partial.json');
  }
  return combined;
}
