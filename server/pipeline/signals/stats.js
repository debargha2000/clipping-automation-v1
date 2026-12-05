export function medianAndMad(values) {
  if (!values || values.length === 0) return { med: 0, scale: 1 };
  const sorted = [...values].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const devs = sorted.map(v => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = devs[Math.floor(devs.length / 2)] || 0;
  return { med, scale: Math.max(1e-3, mad * 1.4826) };
}

export function rollingZScores(series, radius = 30, minScale = 0.5) {
  const n = series.length;
  const z = new Array(n).fill(0);
  if (n === 0) return z;

  // For short videos use global baseline so a single big moment stands out cleanly.
  if (n <= 45) {
    const { med, scale } = medianAndMad(series);
    for (let i = 0; i < n; i++) {
      z[i] = Math.max(-2, Math.min(6, (series[i] - med) / Math.max(scale, minScale)));
    }
    return z;
  }

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n, i + radius + 1);
    const { med, scale } = medianAndMad(series.slice(lo, hi));
    z[i] = Math.max(-2, Math.min(6, (series[i] - med) / Math.max(scale, minScale)));
  }
  return z;
}

export function trailingDeltaSeries(series, lookback = 8) {
  const out = new Array(series.length).fill(0);
  for (let i = 0; i < series.length; i++) {
    const lo = Math.max(0, i - lookback);
    if (i === lo) continue;
    const prevSlice = series.slice(lo, i).sort((a, b) => a - b);
    const prevMed = prevSlice[Math.floor(prevSlice.length / 2)];
    out[i] = Math.max(0, series[i] - prevMed);
  }
  return out;
}
