/**
 * Live ETA formatting & subprocess progress parsers for yt-dlp and FFmpeg `-progress pipe:1`.
 */

export function formatEta(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (!Number.isFinite(s) || s <= 0) return '0s';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return 'unknown size';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let scaled = value;
  for (const unit of units) {
    scaled /= 1024;
    if (scaled < 1024 || unit === 'TiB') return `${scaled.toFixed(1)} ${unit}`;
  }
  return 'unknown size';
}

function parseHumanBytes(raw) {
  const match = /^~?(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/i.exec(String(raw || ''));
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const binary = unit.includes('i');
  const index = { b: 0, kb: 1, mb: 2, gb: 3, tb: 4, kib: 1, mib: 2, gib: 3, tib: 4 }[unit];
  return Number(match[1]) * (binary ? 1024 : 1000) ** index;
}

export function createYtdlpProgressParser(report) {
  let trackIdx = 0;
  let lastRawPct = 0;
  let lastEmitAt = 0;
  let lastPct = -1;

  return chunk => {
    for (const raw of String(chunk || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;

      if (line.startsWith('[youtube]') && /extracting|downloading/i.test(line)) {
        report(12, 'Resolving YouTube stream URLs & player metadata…');
        continue;
      }
      if (line.startsWith('[info]') && /Downloading \d+ format/i.test(line)) {
        const fmt = line.split('format(s):')[1]?.trim() || 'selected streams';
        report(15, `Matched formats (${fmt}) — starting download…`);
        continue;
      }
      if (line.startsWith('[download] Destination:')) {
        trackIdx = Math.min(2, trackIdx + 1);
        lastRawPct = 0;
        const kind = trackIdx === 1 ? 'video stream' : 'audio stream';
        report(trackIdx === 1 ? 16 : 74, `Starting track ${trackIdx}/2 (${kind})…`);
        continue;
      }
      if (line.startsWith('[Merger]')) {
        report(89, 'Muxing video + audio tracks via FFmpeg…');
        continue;
      }

      const dlMatch = /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(\S+)\s+at\s+(\S+)(?:\s+ETA\s+(\S+))?/i.exec(line);
      if (!dlMatch) continue;
      const pct = Math.max(0, Math.min(100, Number(dlMatch[1])));
      if (trackIdx === 0) trackIdx = 1;
      if (lastRawPct >= 95 && pct < 15) trackIdx = 2;
      lastRawPct = pct;

      const size = dlMatch[2].replace(/^~/, '');
      const speed = dlMatch[3];
      const eta = dlMatch[4] && dlMatch[4] !== 'Unknown' ? dlMatch[4] : '…';
      const totalBytes = parseHumanBytes(size);
      const received = totalBytes == null ? '' : ` (~${formatBytes(totalBytes * pct / 100)} received)`;
      // Map stream 1 (heavy video) -> 16..74%, stream 2 (audio) -> 74..88% so progress never jumps back.
      const overall = trackIdx === 1
        ? 16 + Math.round(pct * 0.58)
        : 74 + Math.round(pct * 0.14);

      const now = Date.now();
      if (Math.abs(overall - lastPct) < 1 && now - lastEmitAt < 450) continue;
      lastPct = overall;
      lastEmitAt = now;
      const label = trackIdx === 1 ? 'track 1/2 (video)' : 'track 2/2 (audio)';
      report(overall, `Downloading ${label}: ${pct.toFixed(1)}% of ${size}${received} @ ${speed} · ETA ${eta}`);
    }
  };
}

export function createFfmpegProgressParser(durationSec, onTick) {
  const dur = Math.max(0.5, Number(durationSec) || 1);
  let outSec = 0;
  let speedStr = '';
  let lastEmitAt = 0;

  return chunk => {
    for (const raw of String(chunk || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();

      if (k === 'out_time_us' || k === 'out_time_ms') {
        const us = Number(v);
        if (Number.isFinite(us) && us >= 0) outSec = us / 1_000_000;
      } else if (k === 'speed') {
        if (v && v !== 'N/A') speedStr = v.replace(/\s+/g, '');
      } else if (k === 'progress') {
        const ratio = Math.max(0, Math.min(1, v === 'end' ? 1 : outSec / dur));
        const speedNum = parseFloat(speedStr);
        const etaSec = (Number.isFinite(speedNum) && speedNum > 0.05)
          ? Math.max(0, (dur - outSec) / speedNum)
          : null;
        const now = Date.now();
        if (v === 'end' || now - lastEmitAt >= 450) {
          lastEmitAt = now;
          onTick({ ratio, outSec, speed: speedStr || '…', etaSec });
        }
      }
    }
  };
}
