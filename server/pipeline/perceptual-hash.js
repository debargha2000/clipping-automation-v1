import { extractFramesAsPNG, extractPixelsFromPNG } from './perceptual-hash-core.js';
import { computeFramePHash, combineHashes } from './perceptual-hash-dct.js';

const PHashCache = new Map();

/**
 * Compute perceptual hash for a clip window
 * @param {string} videoPath - Path to source video
 * @param {number} startSec - Start time in seconds
 * @param {number} durationSec - Duration in seconds
 * @param {number} sampleFrames - Number of frames to sample (default 8)
 * @returns {Promise<string>} 64-bit hash as hex string
 */
async function computePHash(videoPath, startSec, durationSec, sampleFrames = 8) {
  const cacheKey = `${videoPath}|${startSec}|${durationSec}|${sampleFrames}`;
  if (PHashCache.has(cacheKey)) {
    return PHashCache.get(cacheKey);
  }

  try {
    const frames = await extractFramesAsPNG(videoPath, startSec, durationSec, sampleFrames);
    if (frames.length === 0) {
      throw new Error('No frames extracted for pHash');
    }

    const hashes = frames.map(frame => computeFramePHash(frame, extractPixelsFromPNG));
    const combinedHash = combineHashes(hashes);

    PHashCache.set(cacheKey, combinedHash);
    return combinedHash;
  } catch (err) {
    PHashCache.delete(cacheKey);
    throw err;
  }
}

/**
 * Calculate Hamming distance between two 64-bit hashes
 * @param {string} hashA - 16-char hex string
 * @param {string} hashB - 16-char hex string
 * @returns {number} Hamming distance (0-64)
 */
export function hammingDistance(hashA, hashB) {
  const a = BigInt('0x' + hashA);
  const b = BigInt('0x' + hashB);
  const xor = a ^ b;

  let distance = 0;
  let val = xor;
  while (val !== 0n) {
    val &= val - 1n;
    distance++;
  }
  return distance;
}

/**
 * Filter out near-duplicate clips, keeping the highest-scored one
 * @param {Array} clips - Clips sorted by score (descending)
 * @param {string} videoPath
 * @param {number} threshold
 * @returns {Promise<Array>} Deduplicated clips
 */
export async function deduplicateClips(clips, videoPath, threshold = 10) {
  const kept = [];
  const seen = new Set();

  for (const clip of clips) {
    if (seen.has(clip.id)) continue;

    let isDuplicate = false;
    for (const keptClip of kept) {
      const hashA = await computePHash(videoPath, clip.start_sec, clip.end_sec - clip.start_sec);
      const hashB = await computePHash(videoPath, keptClip.start_sec, keptClip.end_sec - keptClip.start_sec);
      if (hammingDistance(hashA, hashB) <= threshold) {
        isDuplicate = true;
        break;
      }
    }

    if (!isDuplicate) {
      kept.push(clip);
    }
    seen.add(clip.id);
  }

  return kept;
}

export { extractPixelsFromPNG } from './perceptual-hash-core.js';
export { computeFramePHash } from './perceptual-hash-dct.js';