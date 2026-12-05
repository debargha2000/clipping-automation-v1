export function extractYtdlpSignals(info) {
  const heatmap = Array.isArray(info?.heatmap)
    ? info.heatmap
      .map(h => ({
        start_sec: Number(h.start_time ?? h.start_sec ?? 0),
        end_sec: Number(h.end_time ?? h.end_sec ?? 0),
        value: Math.max(0, Math.min(1, Number(h.value) || 0)),
      }))
      .filter(h => Number.isFinite(h.start_sec) && h.end_sec > h.start_sec)
    : [];

  const chapters = Array.isArray(info?.chapters)
    ? info.chapters
      .map(ch => ({
        start_sec: Number(ch.start_time ?? ch.start_sec ?? 0),
        end_sec: Number(ch.end_time ?? ch.end_sec ?? 0),
        title: String(ch.title || '').trim(),
      }))
      .filter(ch => Number.isFinite(ch.start_sec) && ch.end_sec > ch.start_sec && ch.title)
    : [];

  return { heatmap, chapters };
}
