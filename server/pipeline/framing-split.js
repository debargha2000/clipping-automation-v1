/**
 * Multi-speaker FFmpeg split-screen filtergraph builders (2-speaker vertical stack, 3-speaker pyramid, 4-speaker 2x2).
 */

function cropCenterXExpr(xNorm) {
  const x = Math.max(0.05, Math.min(0.95, Number(xNorm) || 0.5));
  return x.toFixed(3);
}

export function buildMultiSpeakerSplitFilter({ speakerCount = 2, splitLayout = null } = {}) {
  const n = Math.max(2, Math.min(4, Number(splitLayout?.speakerCount || speakerCount || 2)));
  const speakers = Array.isArray(splitLayout?.speakers) ? splitLayout.speakers : [];
  const crops = splitLayout?.crops || {};
  const xAt = (idx, fallback) => cropCenterXExpr(crops[speakers[idx]]?.medianX ?? fallback);

  if (n === 2) {
    const lx = xAt(0, 0.25);
    const rx = xAt(1, 0.75);
    return `split=2[s0][s1];[s0]crop=iw*0.44:ih*0.86:'(iw-ow)*${lx}':ih*0.07,unsharp=3:3:0.30:3:3:0.0,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[p0];[s1]crop=iw*0.44:ih*0.86:'(iw-ow)*${rx}':ih*0.07,unsharp=3:3:0.30:3:3:0.0,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[p1];[p0][p1]vstack=inputs=2`;
  }
  if (n === 3) {
    const x0 = xAt(0, 0.2);
    const x1 = xAt(1, 0.8);
    const x2 = xAt(2, 0.5);
    return `split=3[s0][s1][s2];[s0]crop=iw*0.38:ih*0.84:'(iw-ow)*${x0}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p0];[s1]crop=iw*0.38:ih*0.84:'(iw-ow)*${x1}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p1];[p0][p1]hstack=inputs=2[top];[s2]crop=iw*0.46:ih*0.84:'(iw-ow)*${x2}':ih*0.08,scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960[bot];[top][bot]vstack=inputs=2`;
  }
  const x0 = xAt(0, 0.2);
  const x1 = xAt(1, 0.8);
  const x2 = xAt(2, 0.35);
  const x3 = xAt(3, 0.65);
  return `split=4[s0][s1][s2][s3];[s0]crop=iw*0.38:ih*0.84:'(iw-ow)*${x0}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p0];[s1]crop=iw*0.38:ih*0.84:'(iw-ow)*${x1}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p1];[s2]crop=iw*0.38:ih*0.84:'(iw-ow)*${x2}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p2];[s3]crop=iw*0.38:ih*0.84:'(iw-ow)*${x3}':ih*0.08,scale=540:960:force_original_aspect_ratio=increase:flags=lanczos,crop=540:960[p3];[p0][p1]hstack=inputs=2[top];[p2][p3]hstack=inputs=2[bot];[top][bot]vstack=inputs=2`;
}
