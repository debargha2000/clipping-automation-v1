import path from 'node:path';
import { getClipById, getJobBundle } from '../db/repositories.js';
import { readJsonSafe } from '../infra/process.js';
import { suggestAutoBrollOverlays } from '../pipeline/broll-auto.js';
import { runLipSyncDubbing } from '../pipeline/lipsync.js';
import { generateClipVoiceover, getActiveVoiceoverForClip } from '../pipeline/voiceover.js';

export const STUDIO_TOOL_DEFS = [
  {
    name: 'suggest_broll',
    description: 'Automatically schedule contextual B-roll overlays at topic/speaker transitions and low-motion windows.',
    inputSchema: {
      type: 'object',
      required: ['clip_id'],
      properties: {
        clip_id: { type: 'string' },
        mode: { type: 'string', enum: ['cutaway', 'pip'], default: 'cutaway' },
        max_overlays: { type: 'integer', default: 3 },
      },
    },
  },
  {
    name: 'generate_voiceover',
    description: 'Generate AI TTS voice-over narration track (NVIDIA NIM, Piper, or OS TTS) with audio ducking.',
    inputSchema: {
      type: 'object',
      required: ['clip_id'],
      properties: {
        clip_id: { type: 'string' },
        script_text: { type: 'string' },
        language: { type: 'string', default: 'en' },
        voice: { type: 'string', default: 'default' },
        duck_db: { type: 'number', default: -14 },
        lipsync: { type: 'boolean', default: false },
      },
    },
  },
];

export async function executeStudioTool(name, args = {}, { db, dirs }) {
  if (name === 'suggest_broll') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip) throw new Error(`Clip not found: ${args.clip_id}`);
    const bundle = getJobBundle(db, clip.job_id, { includeClips: false, includeRuns: false });
    const sigs = readJsonSafe(path.join(dirs.jobsDir, clip.job_id, 'signals.json'), {});
    const overlays = await suggestAutoBrollOverlays(db, {
      clip,
      transcript: bundle?.transcript || [],
      visualTimeline: sigs.visualTimeline || [],
      mode: args.mode || 'cutaway',
      maxOverlays: Math.max(1, Math.min(6, Number(args.max_overlays) || 3)),
    });
    return { overlays };
  }

  if (name === 'generate_voiceover') {
    const clip = getClipById(db, String(args.clip_id || ''));
    if (!clip) throw new Error(`Clip not found: ${args.clip_id}`);
    const bundle = !args.script_text ? getJobBundle(db, clip.job_id, { includeClips: false, includeRuns: false }) : null;
    const vo = await generateClipVoiceover(db, {
      clip,
      scriptText: args.script_text || null,
      transcript: bundle?.transcript || [],
      language: args.language || 'en',
      voice: args.voice || 'default',
      duckDb: args.duck_db ?? -14,
      jobsDir: dirs.jobsDir,
    });
    let lipsync = null;
    if (args.lipsync) {
      const b = bundle || getJobBundle(db, clip.job_id, { includeTranscript: false, includeClips: false, includeRuns: false });
      lipsync = await runLipSyncDubbing({ db, clip, videoPath: clip.render_path || b?.job?.source_path, audioPath: vo.audio_path, jobsDir: dirs.jobsDir });
    }
    return { voiceover: getActiveVoiceoverForClip(db, clip.id) || vo, lipsync };
  }

  return null;
}
