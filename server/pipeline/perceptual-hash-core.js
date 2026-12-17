import zlib from 'node:zlib';
import { runProcess } from '../infra/process.js';
import { resolveBinaries } from '../paths.js';

export async function extractFramesAsPNG(videoPath, startSec, durationSec, sampleFrames = 8) {
  const { ffmpeg } = resolveBinaries();
  if (!ffmpeg) throw new Error('ffmpeg binary not found');

  const safeDur = Math.max(0.5, Number(durationSec) || 1);
  const fpsVal = `${Math.max(1, Number(sampleFrames) || 8)}/${safeDur.toFixed(3)}`;
  const args = [
    '-y',
    '-ss', Number(startSec || 0).toFixed(3),
    '-t', safeDur.toFixed(3),
    '-i', videoPath,
    '-vf', `fps=${fpsVal},scale=32:32:flags=lanczos,format=gray`,
    '-frames:v', String(sampleFrames),
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-',
  ];

  const res = await runProcess(ffmpeg, args, { timeoutMs: 30_000, encoding: 'buffer' });
  if (res.code !== 0) {
    throw new Error(`FFmpeg frame extraction failed: ${String(res.stderr).slice(-500)}`);
  }
  return parsePNGFrames(Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout, 'binary'));
}

function parsePNGFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    if (buffer.readUInt32BE(offset) !== 0x89504e47 || buffer.readUInt32BE(offset + 4) !== 0x0d0a1a0a) break;
    let chunkOffset = offset + 8;
    let foundEnd = false;
    while (chunkOffset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(chunkOffset);
      const type = buffer.toString('ascii', chunkOffset + 4, chunkOffset + 8);
      chunkOffset += 12 + length;
      if (chunkOffset > buffer.length) break;
      if (type === 'IEND') {
        foundEnd = true;
        break;
      }
    }
    if (!foundEnd) break;
    frames.push(buffer.subarray(offset, chunkOffset));
    offset = chunkOffset;
  }
  return frames;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Pure Node PNG decoder using zlib.inflateSync supporting 8-bit grayscale (0), RGB (2), and RGBA (6).
 */
export function extractPixelsFromPNG(pngBuffer) {
  const buf = Buffer.isBuffer(pngBuffer) ? pngBuffer : Buffer.from(pngBuffer);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return new Uint8Array(0);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 0;
  const idatChunks = [];
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR' && data.length >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }
  if (!width || !height || bitDepth !== 8 || idatChunks.length === 0) return new Uint8Array(0);

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 4 ? 2 : 0;
  if (!channels) return new Uint8Array(0);
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const prevRow = new Uint8Array(stride);
  const currRow = new Uint8Array(stride);
  const luma = new Uint8Array(width * height);

  let pos = 0;
  for (let y = 0; y < height && pos + 1 + stride <= raw.length; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const val = raw[pos++];
      const a = x >= channels ? currRow[x - channels] : 0;
      const b = prevRow[x];
      const c = x >= channels ? prevRow[x - channels] : 0;
      currRow[x] = filter === 0 ? val
        : filter === 1 ? (val + a) & 0xff
        : filter === 2 ? (val + b) & 0xff
        : filter === 3 ? (val + ((a + b) >> 1)) & 0xff
        : (val + paethPredictor(a, b, c)) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const i = x * channels;
      luma[y * width + x] = channels <= 2
        ? currRow[i]
        : Math.round(0.299 * currRow[i] + 0.587 * currRow[i + 1] + 0.114 * currRow[i + 2]);
    }
    prevRow.set(currRow);
  }
  return luma;
}
