#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { runProcess } from '../server/infra/process.js';
import { resolveBinaries, PROJECT_ROOT } from '../server/paths.js';

const TRANSCRIPTION_TEXTS = {
  'clean-gaming': 'Clutch play in the final round wins the match for the blue team.',
  'clean-podcast': 'Honestly the secret nobody talks about is simple consistent practice every day.',
  'clean-tutorial': 'First open the settings menu. Second enable captions. Third save your changes.',
};

function parseArgs(argv) {
  const args = { out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i] || null;
    else if (argv[i] === '--help' || argv[i] === '-h') args.help = true;
    else if (!args.out) args.out = argv[i];
  }
  return args;
}

async function synthesizeSpeech(text, outWav) {
  const script = [
    'Add-Type -AssemblyName System.Speech;',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
    '$s.Rate = 0;',
    `$s.SetOutputToWaveFile('${outWav.replace(/'/g, "''")}');`,
    `$s.Speak('${text.replace(/'/g, "''")}');`,
    '$s.Dispose();',
  ].join(' ');
  const res = await runProcess('powershell.exe', ['-NoProfile', '-Command', script]);
  if (res.code !== 0) throw new Error(`speech synthesis failed: ${res.stderr.slice(-300)}`);
}

async function degrade(ffmpeg, inputWav, outWav, filterComplexArgs) {
  const res = await runProcess(ffmpeg, ['-y', ...filterComplexArgs(inputWav, outWav)]);
  if (res.code !== 0) throw new Error(`degradation failed for ${path.basename(outWav)}: ${res.stderr.slice(-300)}`);
}

function buildScoringCase({ durationSec, preset, peaks, peakSegments, fillerText, goldenWindows, targetCount, heatmap = [] }) {
  const segments = [];
  const peakStarts = new Set(peakSegments.map(s => s.start_sec));
  for (let t = 0; t < durationSec; t += 8) {
    if (peakStarts.has(t)) continue;
    if (peakSegments.some(s => s.start_sec >= t && s.start_sec < t + 8)) continue;
    segments.push({ start_sec: t, end_sec: Math.min(durationSec, t + 6), text: fillerText });
  }
  for (const seg of peakSegments) segments.push({ ...seg });
  segments.sort((a, b) => a.start_sec - b.start_sec);

  const audioTimeline = [];
  const visualTimeline = [];
  for (let s = 0; s < durationSec; s++) {
    const peak = peaks.find(p => s >= p.start && s <= p.end);
    audioTimeline.push({ t: s, rms_db: peak ? peak.audioDb : -32, peak_db: peak ? -2 : -22 });
    visualTimeline.push({ t: s, mafd: peak ? peak.mafd : 0.4, sceneScore: peak ? 12 : 0.2 });
  }
  return { durationSec, preset, targetCount, segments, audioTimeline, visualTimeline, heatmap, goldenWindows };
}

function scoringCases() {
  return {
    'gaming-comeback': buildScoringCase({
      durationSec: 360,
      preset: 'gaming',
      targetCount: 3,
      peaks: [
        { start: 52, end: 60, audioDb: -8, mafd: 16 },
        { start: 238, end: 246, audioDb: -11, mafd: 12 },
      ],
      peakSegments: [
        { start_sec: 48, end_sec: 54, text: 'Wait hold on watch this setup closely.' },
        { start_sec: 54.5, end_sec: 59, text: 'OH NO WAY THAT CLUTCH ACTUALLY WORKED!' },
        { start_sec: 59.5, end_sec: 64, text: 'Everyone lost their minds at that play!' },
        { start_sec: 232, end_sec: 240, text: 'Honestly nobody expected this comeback setup.' },
        { start_sec: 240.5, end_sec: 245, text: 'Wait wait wait look what just happened!' },
        { start_sec: 245.5, end_sec: 250, text: 'Chat absolutely exploded right there!' },
      ],
      fillerText: 'Okay yeah moving over to the next menu option now.',
      goldenWindows: [
        { start_sec: 48, end_sec: 64 },
        { start_sec: 232, end_sec: 250 },
      ],
    }),
    'podcast-hot-take': buildScoringCase({
      durationSec: 240,
      preset: 'podcast',
      targetCount: 2,
      peaks: [{ start: 92, end: 100, audioDb: -18, mafd: 1.2 }],
      peakSegments: [
        { start_sec: 88, end_sec: 94, text: 'Honestly everyone thinks grind is the answer but the truth is different.' },
        { start_sec: 94.5, end_sec: 100, text: 'The best advice is always start smaller than you think and never stop!' },
        { start_sec: 100.5, end_sec: 106, text: 'That is the secret to consistency nobody tells you.' },
      ],
      fillerText: 'So um yeah that is kind of what happened next anyway.',
      goldenWindows: [{ start_sec: 88, end_sec: 106 }],
    }),
    'reaction-burst': buildScoringCase({
      durationSec: 180,
      preset: 'reaction',
      targetCount: 1,
      peaks: [{ start: 28, end: 34, audioDb: -7, mafd: 18 }],
      peakSegments: [
        { start_sec: 24, end_sec: 29, text: 'Wait wait hold on what is about to happen here?' },
        { start_sec: 29.5, end_sec: 34, text: 'NO WAY THAT ACTUALLY JUST HAPPENED OH MY GOD!' },
        { start_sec: 34.5, end_sec: 38, text: 'Did everyone see that unbelievable reveal?' },
      ],
      fillerText: 'Alright just watching quietly for a bit now.',
      heatmap: [{ start_sec: 28, end_sec: 35, value: 0.93 }],
      goldenWindows: [{ start_sec: 24, end_sec: 38 }],
    }),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.error('Usage: node scripts/generate-corpus.mjs [--out <corpus-dir>]');
    console.error('Generates synthetic labeled benchmark cases (clean + degraded transcription, golden-window scoring). Requires Windows speech synthesis + ffmpeg.');
    process.exit(0);
  }
  if (process.platform !== 'win32') throw new Error('corpus generation requires Windows speech synthesis (System.Speech)');
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');

  const corpusDir = path.resolve(args.out || path.join(PROJECT_ROOT, 'benchmarks'));
  const transcriptionDir = path.join(corpusDir, 'transcription');
  const scoringDir = path.join(corpusDir, 'scoring');
  fs.mkdirSync(transcriptionDir, { recursive: true });
  fs.mkdirSync(scoringDir, { recursive: true });

  const transcriptionCases = [];
  const cleanPaths = {};
  for (const [name, text] of Object.entries(TRANSCRIPTION_TEXTS)) {
    const wavPath = path.join(transcriptionDir, `${name}.wav`);
    await synthesizeSpeech(text, wavPath);
    fs.writeFileSync(path.join(transcriptionDir, `${name}.txt`), `${text}\n`, 'utf8');
    cleanPaths[name] = wavPath;
    transcriptionCases.push({ file: `${name}.wav`, reference: `${name}.txt`, method: 'synthetic-clean' });
  }

  const gamingWav = cleanPaths['clean-gaming'];
  await degrade(ffmpeg, gamingWav, path.join(transcriptionDir, 'degraded-noise.wav'), (input, out) => [
    '-i', input, '-f', 'lavfi', '-i', 'anoisesrc=d=30:c=pink:a=0.06',
    '-filter_complex', '[0:a][1:a]amix=inputs=2:duration=first:normalize=0[a]', '-map', '[a]', '-shortest', out,
  ]);
  fs.writeFileSync(path.join(transcriptionDir, 'degraded-noise.txt'), `${TRANSCRIPTION_TEXTS['clean-gaming']}\n`, 'utf8');
  transcriptionCases.push({ file: 'degraded-noise.wav', reference: 'degraded-noise.txt', method: 'pink-noise-mix' });

  await degrade(ffmpeg, gamingWav, path.join(transcriptionDir, 'degraded-tempo.wav'), (input, out) => [
    '-i', input, '-filter:a', 'atempo=1.25', out,
  ]);
  fs.writeFileSync(path.join(transcriptionDir, 'degraded-tempo.txt'), `${TRANSCRIPTION_TEXTS['clean-gaming']}\n`, 'utf8');
  transcriptionCases.push({ file: 'degraded-tempo.wav', reference: 'degraded-tempo.txt', method: 'atempo=1.25' });

  await degrade(ffmpeg, gamingWav, path.join(transcriptionDir, 'degraded-lowpass.wav'), (input, out) => [
    '-i', input, '-filter:a', 'lowpass=f=1200', out,
  ]);
  fs.writeFileSync(path.join(transcriptionDir, 'degraded-lowpass.txt'), `${TRANSCRIPTION_TEXTS['clean-gaming']}\n`, 'utf8');
  transcriptionCases.push({ file: 'degraded-lowpass.wav', reference: 'degraded-lowpass.txt', method: 'lowpass=1200Hz' });

  const scoringCaseNames = [];
  for (const [name, caseData] of Object.entries(scoringCases())) {
    fs.writeFileSync(path.join(scoringDir, `${name}.json`), JSON.stringify(caseData, null, 2), 'utf8');
    scoringCaseNames.push(`${name}.json`);
  }

  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    kind: 'synthetic-labeled-corpus',
    disclaimer: 'Synthetic labels by construction (Windows speech synthesis + FFmpeg degradations + hand-authored golden windows). Not human-recorded ground truth; use as a held-out regression set, not real-world accuracy evidence.',
    transcription: { dir: 'transcription', cases: transcriptionCases },
    scoring: { dir: 'scoring', cases: scoringCaseNames },
  };
  fs.writeFileSync(path.join(corpusDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(JSON.stringify({ ok: true, corpusDir, transcriptionCases: transcriptionCases.length, scoringCases: scoringCaseNames.length }, null, 2));
}

await main().catch(err => {
  console.error(`Corpus generation failed: ${err?.message || err}`);
  process.exit(1);
});
