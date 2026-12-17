/**
 * Builds a dynamic FFmpeg crop expression that snaps instantaneously on real shot cuts
 * and smoothly pans (0.45s ramp) within continuous shots without micro-jitter.
 */
export function buildDynamicCropFilter(keyframes, medianX = 0.5) {
  const safeMedian = Math.max(0, Math.min(1, Number(medianX) || 0.5));
  const kf = Array.isArray(keyframes) && keyframes.length > 0 ? keyframes : [{ t: 0, x: safeMedian }];
  if (kf.length === 1) {
    const x = Math.max(0, Math.min(1, Number(kf[0].x ?? safeMedian)));
    return `crop=trunc(ih*9/16/2)*2:ih:'trunc((iw-ow)*${x.toFixed(3)})':0`;
  }

  const capped = kf.slice(0, 16);
  let expr = Number(capped[capped.length - 1].x ?? safeMedian).toFixed(3);
  for (let i = capped.length - 2; i >= 0; i--) {
    const nextKf = capped[i + 1];
    const nextT = Math.max(0, Number(nextKf.t) || 0);
    const val = Math.max(0, Math.min(1, Number(capped[i].x ?? safeMedian)));
    const nextVal = Math.max(0, Math.min(1, Number(nextKf.x ?? safeMedian)));
    if (nextKf.cut || Math.abs(nextVal - val) < 0.02) {
      expr = `if(lt(t,${nextT.toFixed(2)}),${val.toFixed(3)},${expr})`;
    } else {
      const panStart = Math.max(0, nextT - 0.45);
      const dt = Math.max(0.15, nextT - panStart);
      const delta = nextVal - val;
      const ramp = `(${val.toFixed(3)}+${delta.toFixed(3)}*clip((t-${panStart.toFixed(2)})/${dt.toFixed(2)},0,1))`;
      expr = `if(lt(t,${nextT.toFixed(2)}),${ramp},${expr})`;
    }
  }
  return `crop=trunc(ih*9/16/2)*2:ih:'trunc(max(0,(iw-ow)*(${expr})))':0`;
}