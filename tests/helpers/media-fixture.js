import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runProcess } from '../../server/hermes.js';
import { resolveBinaries } from '../../server/paths.js';

const TEST_SCRIPT = 'Welcome to ClipSmith! First, here is an unbelievable clutch tip that wins every match. Second, honestly nobody talks about this surprise reveal in streaming setup. Finally, drop a comment if that secret trick helped you today.';

async function synthesizeSpeechWav(wavPath) {
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Speech;',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      '$s.Rate = 0;',
      `$s.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}');`,
      `$s.Speak("${TEST_SCRIPT}");`,
      '$s.Dispose();',
    ].join(' ');
    const psRes = await runProcess('powershell.exe', ['-NoProfile', '-Command', script]);
    if (psRes.code === 0 && fs.existsSync(wavPath)) return;
    throw new Error(`Windows Speech synthesis failed: ${psRes.stderr}`);
  }
  if (process.platform === 'darwin') {
    const sayRes = await runProcess('say', ['-o', wavPath, '--data-format=LEI16@16000', TEST_SCRIPT]);
    if (sayRes.code === 0 && fs.existsSync(wavPath)) return;
    throw new Error(`macOS say synthesis failed: ${sayRes.stderr}`);
  }
  for (const bin of ['espeak-ng', 'espeak']) {
    const res = await runProcess(bin, ['-w', wavPath, TEST_SCRIPT]).catch(() => null);
    if (res?.code === 0 && fs.existsSync(wavPath)) return;
  }
  throw new Error('Speech synthesis requires Windows SAPI, macOS say, or espeak-ng/espeak on Linux.');
}

export async function createSpokenTestVideo(outMp4) {
  const wavPath = outMp4.replace(/\.mp4$/, '.wav');
  await synthesizeSpeechWav(wavPath);
  assert.ok(fs.existsSync(wavPath), 'Synthesized WAV missing');

  const { ffmpeg } = resolveBinaries();
  assert.ok(ffmpeg, 'ffmpeg must be available');

  const ffRes = await runProcess(ffmpeg, [
    '-y',
    '-f', 'lavfi',
    '-i', 'testsrc2=size=1280x720:rate=30',
    '-i', wavPath,
    '-shortest',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ar', '44100',
    outMp4,
  ], {});
  assert.equal(ffRes.code, 0, `Test MP4 mux failed: ${ffRes.stderr}`);
  fs.unlinkSync(wavPath);
}

export async function waitForJobTerminal(baseUrl, jobId, intervalMs = 1000) {
  while (true) {
    const res = await fetch(`${baseUrl}/api/jobs?id=${jobId}`);
    const bundle = await res.json();
    if (bundle.job.status === 'done' || bundle.job.status === 'failed') return bundle;
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

export async function waitForClipRendered(baseUrl, jobId, clipId, intervalMs = 600) {
  while (true) {
    const res = await fetch(`${baseUrl}/api/jobs?id=${jobId}`);
    const bundle = await res.json();
    const clip = bundle.clips.find(c => c.id === clipId);
    if (clip.render_status === 'rendered' || clip.render_status === 'failed') return clip;
    await new Promise(r => setTimeout(r, intervalMs));
  }
}
