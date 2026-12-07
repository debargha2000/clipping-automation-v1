function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0');
}

function formatAssTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.min(99, Math.floor((s - Math.floor(s)) * 100));
  return `${h}:${pad2(m)}:${pad2(sec)}.${pad2(cs)}`;
}

function formatSrtTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.min(999, Math.floor((s - Math.floor(s)) * 1000));
  return `${pad2(h)}:${pad2(m)}:${pad2(sec)},${String(ms).padStart(3, '0')}`;
}

function escapeAssText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\N')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .trim();
}

export function buildClipCaptionCues({ segments, clipStart, clipEnd }) {
  const cues = [];
  const startBound = Number(clipStart);
  const endBound = Number(clipEnd);
  const dur = Math.max(0.5, endBound - startBound);

  const allWords = [];
  for (const seg of segments || []) {
    const words = Array.isArray(seg.words) ? seg.words : [];
    for (const w of words) {
      const ws = Number(w.start);
      const we = Number(w.end);
      if (Number.isFinite(ws) && Number.isFinite(we) && we > startBound && ws < endBound) {
        allWords.push({
          start: Math.max(0, ws - startBound),
          end: Math.min(dur, Math.max(0.05, we - startBound)),
          word: String(w.word || '').trim(),
        });
      }
    }
  }

  if (allWords.length > 0) {
    let chunk = [];
    const flushChunk = () => {
      if (chunk.length === 0) return;
      cues.push({
        start: chunk[0].start,
        end: Math.max(chunk[0].start + 0.35, chunk[chunk.length - 1].end),
        text: chunk.map(x => x.word).join(' '),
        words: chunk.map(x => ({
          word: x.word,
          durCs: Math.max(6, Math.round((x.end - x.start) * 100)),
        })),
      });
      chunk = [];
    };

    for (let i = 0; i < allWords.length; i++) {
      const w = allWords[i];
      if (!w.word) continue;
      chunk.push(w);
      const endsSentence = /[.!?]$/.test(w.word);
      const span = chunk[chunk.length - 1].end - chunk[0].start;
      const charCount = chunk.reduce((acc, item) => acc + item.word.length + 1, 0);
      const nextGap = i + 1 < allWords.length ? allWords[i + 1].start - w.end : 99;
      if (chunk.length >= 3 || charCount >= 22 || endsSentence || span >= 2.0 || nextGap > 0.42) {
        flushChunk();
      }
    }
    flushChunk();
    return cues;
  }

  for (const seg of segments || []) {
    const ss = Number(seg.start_sec ?? seg.start ?? 0);
    const se = Number(seg.end_sec ?? seg.end ?? 0);
    if (se <= startBound || ss >= endBound) continue;
    const relStart = Math.max(0, ss - startBound);
    const relEnd = Math.min(dur, Math.max(relStart + 0.4, se - startBound));
    const txt = String(seg.text || '').trim();
    if (txt) {
      cues.push({ start: relStart, end: relEnd, text: txt, words: [] });
    }
  }
  return cues;
}

export function buildAssContent({
  cues,
  hook,
  clipDuration,
  subtitleStyle = 'karaoke',
  showHookBanner = true,
}) {
  const dur = Math.max(1, Number(clipDuration) || 10);
  const style = ['karaoke', 'bold', 'clean'].includes(subtitleStyle) ? subtitleStyle : 'karaoke';
  const captionSize = style === 'clean' ? 54 : 62;
  // In karaoke mode, PrimaryColour highlights active spoken words in mint green (#C6FF3D -> &H003DFFC6)
  // while SecondaryColour keeps upcoming words white (&H00FFFFFF).
  const captionPrimary = style === 'karaoke' ? '&H003DFFC6' : '&H00FFFFFF';
  const captionSecondary = '&H00FFFFFF';

  const header = `[Script Info]
Title: ClipSmith Vertical Captions
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: 1080
PlayResY: 1920

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Arial,${captionSize},${captionPrimary},${captionSecondary},&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,4,2,2,72,72,265,1
Style: Hook,Arial,54,&H003DFFC6,&H00FFFFFF,&H00000000,&HB00A0B0D,-1,0,0,0,100,100,0,0,3,14,0,8,72,72,165,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const lines = [header];

  const cleanHook = escapeAssText(hook);
  if (showHookBanner && style !== 'clean' && cleanHook) {
    const hookEnd = Math.min(dur, 2.8);
    lines.push(`Dialogue: 1,0:00:00.00,${formatAssTime(hookEnd)},Hook,,0,0,0,,{\\fad(120,160)\\fscx92\\fscy92\\t(0,150,\\fscx100\\fscy100)}${cleanHook}`);
  }

  for (const cue of cues) {
    let body = '';
    if (style === 'karaoke' && Array.isArray(cue.words) && cue.words.length > 0) {
      body = cue.words
        .map(w => `{\\kf${Math.max(5, Math.round(Number(w.durCs) || 20))}}${escapeAssText(w.word)}`)
        .join(' ')
        .trim();
    } else {
      body = escapeAssText(cue.text);
    }
    if (!body) continue;
    lines.push(`Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Caption,,0,0,0,,${body}`);
  }

  return lines.join('\n') + '\n';
}

export function buildSrtContent({ cues }) {
  return cues
    .map((cue, idx) => {
      const text = String(cue.text || '').replace(/-->/g, '- ->').replace(/\r\n?/g, '\n');
      return `${idx + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${text}\n`;
    })
    .join('\n');
}

export function buildSrtPathFromAss(assPath) {
  return assPath ? String(assPath).replace(/\.ass$/i, '.srt') : null;
}

export function escapeFfmpegFilterPath(filePath) {
  return String(filePath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "'\\''");
}
